import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { requireAdmin, requireAuthenticatedMember, requireMember } from '../auth/middleware.js';
import type { AppDatabase } from '../db/client.js';
import { HttpError } from '../errors.js';
import {
  createIntakeReceipt,
  createOwnMediaReceipt,
  editReceipt,
  getInStockCounter,
  getReceiptCardDetail,
  handOverReceipt,
  listReceipts,
  type InStockCounter,
  type ReceiptCard,
  type ReceiptCardDetail,
  type ReceiptListItem,
} from '../domain/receipts.js';
import { todayInMoscow } from '../domain/dates.js';
import {
  MAX_PHOTO_BYTES,
  buildPhotoRelativePath,
  detectImageFormat,
  removePhotoFile,
  savePhotoFile,
} from '../domain/photos.js';
import type { ProjectSelector } from '../domain/projects.js';
import { receiptIdParamsSchema } from './id-params.js';

/**
 * The receipt routes (issues #24–26, #28): POST /api/receipts records an intake
 * («поступление») from the mini app's short form; GET /api/receipts lists
 * cards with filters and the «в наличии» counter; GET /api/receipts/:id
 * reads one card back; PATCH /api/receipts/:id is the administrator card
 * correction (issue #28); POST /api/receipts/:id/handover marks a «в наличии»
 * card as handed over («отдача»); POST /api/receipts/own-media records
 * «свои носители», which are born already handed over.
 */

/** Multipart part name that carries the photo file. */
const PHOTO_FIELD_NAME = 'photo';

/** The @fastify/multipart error code for a file over the configured limit. */
const REQUEST_FILE_TOO_LARGE_CODE = 'FST_REQ_FILE_TOO_LARGE';

/**
 * The response body of the card list (issue #26): the filtered cards plus
 * the «в наличии» counter the main screen shows (decision #5).
 */
export interface ReceiptListResponse {
  /** Cards matching the filters, newest first; deleted cards are visible
   *  only to administrators, marked by their deletedAt stamp. */
  receipts: ReceiptListItem[];
  /** The «в наличии» summary of the whole registry (decision #5). */
  counter: InStockCounter;
}

/**
 * Validation schema for the card list query (issue #26). Date bounds are
 * 'YYYY-MM-DD' business dates (zod checks the calendar date itself).
 * Unknown parameters are stripped by zod, so clients may add parameters
 * without breaking the list.
 */
const receiptListQuerySchema = z.object({
  projectId: z.coerce.number().int().min(1).optional(),
  intakeDateFrom: z.iso.date().optional(),
  intakeDateTo: z.iso.date().optional(),
  handoverDateFrom: z.iso.date().optional(),
  handoverDateTo: z.iso.date().optional(),
});

/**
 * Validation schema for the handover body. The note is the only input: a
 * partial handover is described there and changes nothing else (decision
 * #7). Unknown fields are ignored, like on the intake form.
 */
const handoverBodySchema = z.object({
  handoverNote: z.string().optional(),
});

/**
 * Validation schema for the admin card-correction body (issue #28).
 *
 * Strict: an unknown key — including the immutable `kind`, `photoPath`,
 * the soft-delete stamps, and the author ids — is rejected with 400
 * validation_failed, so a non-editable field can never slip into a
 * correction. Dates are 'YYYY-MM-DD' business dates (zod checks the
 * calendar date); text fields follow the form convention — an empty or
 * whitespace-only value stores as null and clears the field. At least one
 * editable field is required: an empty correction is not a request.
 *
 * Known limitation (spec #17 review): business dates are correctable but
 * not clearable via the API — a provided date always stores a value, and
 * no body clears intakeDate/handoverDate back to null. Clearing a
 * mistaken handover date is a product decision deferred to a future
 * slice; text fields, by contrast, clear on an empty string.
 */
const receiptEditBodySchema = z
  .object({
    mediaTypeId: z.coerce.number().int().min(1).optional(),
    quantity: z.coerce.number().int().min(1).optional(),
    projectId: z.coerce.number().int().min(1).optional(),
    naming: z.string().optional(),
    intakeDate: z.iso.date().optional(),
    intakeNote: z.string().optional(),
    handoverDate: z.iso.date().optional(),
    handoverNote: z.string().optional(),
  })
  .strict()
  .refine((body) => Object.values(body).some((value) => value !== undefined), {
    message: 'Provide at least one card field to correct',
  });

/**
 * Validation schema for the own-media («свои носители») short form.
 * Multipart delivers every field as a string, so ids and the quantity are
 * coerced. The project is referenced by id only: own media picks from
 * existing projects and never creates one on the spot (issue #25). There is
 * no naming field — own media never fills naming (docs/data-model.md).
 */
const ownMediaFormSchema = z.object({
  projectId: z.coerce.number().int().min(1),
  mediaTypeId: z.coerce.number().int().min(1),
  quantity: z.coerce.number().int().min(1),
  handoverNote: z.string().optional(),
});

/**
 * Validation schema for the intake form fields. Multipart delivers every
 * field as a string, so ids and the quantity are coerced; the project is
 * referenced by exactly one of projectId (existing) or projectName (new).
 */
const intakeFormSchema = z
  .object({
    projectId: z.coerce.number().int().min(1).optional(),
    projectName: z.string().trim().min(1).optional(),
    mediaTypeId: z.coerce.number().int().min(1),
    quantity: z.coerce.number().int().min(1),
    naming: z.string().optional(),
    intakeNote: z.string().optional(),
  })
  .refine((form) => (form.projectId === undefined) !== (form.projectName === undefined), {
    message: 'Provide exactly one of projectId or projectName',
  });

/** The intake form fields after zod validation. */
type ValidatedIntakeForm = z.infer<typeof intakeFormSchema>;

/**
 * Normalizes an optional text field: an absent, empty, or whitespace-only
 * form field means "not provided" and stores as null; a provided value
 * stores trimmed, matching how projectName is trimmed at validation.
 *
 * @param value The raw form value, undefined when the field was absent.
 * @returns The trimmed value to store, or null.
 */
function optionalTextToNullable(value: string | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed === undefined || trimmed === '' ? null : trimmed;
}

/** A multipart card form reduced to its text fields and the photo bytes. */
interface CardMultipartForm {
  /** Text fields keyed by part name; unknown names are ignored. */
  fields: Record<string, string>;
  /** The photo part bytes, or null when no photo part was sent. */
  photoBytes: Buffer | null;
}

/** Reports whether an error is the multipart plugin's file-size error. */
function isRequestFileTooLargeError(error: unknown): boolean {
  return error instanceof Error && (error as { code?: unknown }).code === REQUEST_FILE_TOO_LARGE_CODE;
}

/**
 * Consumes a multipart card request into text fields plus photo bytes.
 *
 * Every part is consumed as it arrives (an unconsumed file stream would
 * stall the parser). Exactly one photo part is allowed; a second one is a
 * validation error. A file part that is not the photo is rejected: the form
 * carries one photo and nothing else.
 *
 * @param request The incoming multipart request.
 * @returns The collected fields and photo bytes.
 * @throws HttpError 413 "photo_too_large" over the size limit;
 *   400 "validation_failed" for extra file parts or duplicate photos.
 */
async function collectCardMultipartForm(request: FastifyRequest): Promise<CardMultipartForm> {
  const fields: Record<string, string> = {};
  const photoBuffers: Buffer[] = [];

  try {
    for await (const part of request.parts()) {
      if (part.type === 'field') {
        // A multipart text field is a string at runtime; the plugin types
        // the value as unknown, so narrow it instead of trusting it.
        if (typeof part.value !== 'string') {
          throw new HttpError(400, 'validation_failed', `Field "${part.fieldname}" is not a text value`);
        }
        fields[part.fieldname] = part.value;
        continue;
      }
      if (part.fieldname !== PHOTO_FIELD_NAME) {
        throw new HttpError(400, 'validation_failed', `Unexpected file part "${part.fieldname}"`);
      }
      photoBuffers.push(await part.toBuffer());
    }
  } catch (error) {
    if (isRequestFileTooLargeError(error)) {
      throw new HttpError(413, 'photo_too_large', `Photo must be ${MAX_PHOTO_BYTES} bytes or smaller`);
    }
    throw error;
  }

  if (photoBuffers.length > 1) {
    throw new HttpError(400, 'validation_failed', 'The form carries exactly one photo');
  }
  return { fields, photoBytes: photoBuffers[0] ?? null };
}

/**
 * Builds the project selector from validated form fields.
 *
 * @param form The validated intake form.
 * @returns The selector for the receipt domain operation.
 * @throws If neither field is present (unreachable after the zod refine).
 */
function toIntakeProjectSelector(form: ValidatedIntakeForm): ProjectSelector {
  if (form.projectId !== undefined) {
    return { kind: 'existing', projectId: form.projectId };
  }
  if (form.projectName !== undefined) {
    return { kind: 'new', projectName: form.projectName };
  }
  throw new HttpError(400, 'validation_failed', 'Provide exactly one of projectId or projectName');
}

/**
 * Validates photo bytes by file signature and stores them under the
 * month/uuid rule (docs/data-model.md).
 *
 * @param storageDirectory Root directory the `photos/` tree lives under.
 * @param businessDate The card's business date ('YYYY-MM-DD', Europe/Moscow);
 *   its year-month selects the folder.
 * @param photoBytes The uploaded photo bytes.
 * @returns The relative path the photo was stored under.
 * @throws HttpError 400 "photo_unsupported_type" when the bytes are neither
 *   jpeg nor png; the underlying fs error when the write fails.
 */
function storeValidatedPhoto(
  storageDirectory: string,
  businessDate: string,
  photoBytes: Buffer,
): string {
  const imageFormat = detectImageFormat(photoBytes);
  if (imageFormat === null) {
    throw new HttpError(400, 'photo_unsupported_type', 'Photo must be a jpeg or png image');
  }
  const relativePath = buildPhotoRelativePath(businessDate, imageFormat);
  savePhotoFile(storageDirectory, relativePath, photoBytes);
  return relativePath;
}

/**
 * Runs a card-creation operation and rolls the stored photo back when it
 * fails.
 *
 * The photo hits the disk before the transaction because the transaction
 * stores its relative path. When the transaction is rejected, the file is
 * removed so the rejected card leaves no orphan behind; the cleanup is
 * best-effort — a failing removal must not mask the original error, since
 * an orphan file is recoverable and a hidden cause is not.
 *
 * @param storageDirectory Root directory the `photos/` tree lives under.
 * @param photoPath The relative path of the stored photo, or null when the
 *   form carried none.
 * @param createCard Runs the domain operation that writes the card.
 * @returns The created card.
 * @throws Whatever the domain operation throws, after removing the photo
 *   file when possible.
 */
function createCardWithPhotoRollback(
  storageDirectory: string,
  photoPath: string | null,
  createCard: () => ReceiptCard,
): ReceiptCard {
  try {
    return createCard();
  } catch (error) {
    if (photoPath !== null) {
      try {
        removePhotoFile(storageDirectory, photoPath);
      } catch {
        // Intentionally swallowed; see the docstring above.
      }
    }
    throw error;
  }
}

/**
 * Registers the receipt routes (issues #24–26).
 *
 * POST /api/receipts records an intake from the short form: the project is
 * resolved or created on the spot, the photo is stored under the month/uuid
 * rule before the transaction, and the card, change-log entry, and outbox
 * row are written in one transaction. The business date is «сегодня» in
 * Europe/Moscow and the author is the authenticated member; both are set by
 * the server, never taken from the form.
 *
 * GET /api/receipts lists cards with optional filters (project, intake
 * date range, handover date range — decision #5) and the whole-registry
 * «в наличии» counter (issue #26). Cards are newest first; soft-deleted
 * cards are hidden from participants and shown to administrators, marked
 * by their deletedAt stamp (decision #3). Every list item also carries the
 * display author name resolved from the users directory (issue #71): the
 * intake author, or the handover author for «свои носители» cards.
 *
 * GET /api/receipts/:id reads one card back. Soft-deleted cards are hidden
 * from participants and shown to administrators (decision #3). The answer
 * carries the issue #50 detail extension (domain/receipts.ts
 * ReceiptCardDetail): the soft-delete stamp — the «удалён» marker source
 * of the admin card screen, always null for participants because deleted
 * cards stay invisible to them — and the display names of the intake and
 * handover authors, resolved from the users directory in one batched
 * lookup.
 *
 * PATCH /api/receipts/:id is the administrator card correction (issue
 * #28): any field of the card, including the business dates, provided as
 * JSON; `kind` is immutable and the strict body schema rejects it. Every
 * changed field is logged as its own «edited» change-journal row with the
 * «было → стало» values, the author, and the time (domain operation);
 * unchanged fields produce no rows. Participants are rejected with 403
 * "forbidden" by the requireAdmin guard.
 *
 * POST /api/receipts/:id/handover stamps a «в наличии» card with today's
 * Moscow date and the authenticated member as handover author; the card
 * update, change-log entry, and outbox row share one transaction.
 *
 * POST /api/receipts/own-media records «свои носители»: the project must
 * already exist, the photo is optional, and the card is born already handed
 * over (today's Moscow date, the authenticated member as author). The card,
 * change-log entry, and «own_media_handed_over» outbox row share one
 * transaction.
 *
 * All routes require an authenticated member — participants and
 * administrators alike; the card correction additionally requires the
 * administrator role (requireAdmin, 403 "forbidden" for participants).
 *
 * @param app The Fastify instance to register the routes on.
 * @param database The Drizzle instance to query.
 * @param photoStorageDirectory Root directory the `photos/` tree lives under.
 */
export function registerReceiptRoutes(
  app: FastifyInstance,
  database: AppDatabase,
  photoStorageDirectory: string,
): void {
  app.post('/api/receipts', { preHandler: requireMember }, async (request, reply) => {
    if (!request.isMultipart()) {
      throw new HttpError(415, 'unsupported_media_type', 'Receipt intake expects a multipart/form-data request');
    }

    const { fields, photoBytes } = await collectCardMultipartForm(request);
    const form = intakeFormSchema.parse(fields);

    if (photoBytes === null) {
      throw new HttpError(400, 'photo_required', 'A photo is required at intake');
    }

    // One «now» per request: the business date stamps the card and selects
    // the photo's year-month folder.
    const intakeDate = todayInMoscow();
    const photoPath = storeValidatedPhoto(photoStorageDirectory, intakeDate, photoBytes);

    const card = createCardWithPhotoRollback(photoStorageDirectory, photoPath, () =>
      createIntakeReceipt(database, {
        project: toIntakeProjectSelector(form),
        mediaTypeId: form.mediaTypeId,
        quantity: form.quantity,
        naming: optionalTextToNullable(form.naming),
        intakeNote: optionalTextToNullable(form.intakeNote),
        intakeDate,
        photoPath,
        author: requireAuthenticatedMember(request),
      }),
    );
    return reply.status(201).send(card);
  });

  app.get('/api/receipts', { preHandler: requireMember }, async (request): Promise<ReceiptListResponse> => {
    const query = receiptListQuerySchema.parse(request.query);
    return {
      receipts: listReceipts(database, query, requireAuthenticatedMember(request)),
      counter: getInStockCounter(database),
    };
  });

  app.get('/api/receipts/:id', { preHandler: requireMember }, async (request, reply) => {
    const { id } = receiptIdParamsSchema.parse(request.params);
    const viewer = requireAuthenticatedMember(request);
    // The issue #50 detail read: the card plus its soft-delete stamp and
    // the display names of the intake and handover authors — the facts
    // the admin card screen renders. Visibility is unchanged (decision
    // #3): participants only ever receive the card for live cards, a
    // deleted card stays a 404 for them.
    const card: ReceiptCardDetail | null = getReceiptCardDetail(database, id, viewer);
    if (card === null) {
      // Missing or hidden from this viewer (deleted, non-admin) — the same
      // answer either way, so existence is not leaked (decision #3).
      throw new HttpError(404, 'receipt_not_found', `Receipt ${id} does not exist`);
    }
    return reply.status(200).send(card);
  });

  // PATCH /api/receipts/:id — administrator card correction (issue #28):
  // any field of the card, including the business dates; `kind` is
  // immutable and the strict body schema rejects it. Every changed field
  // lands in the change journal as its own «edited» row (domain operation).
  app.patch('/api/receipts/:id', { preHandler: requireAdmin }, async (request, reply) => {
    const { id } = receiptIdParamsSchema.parse(request.params);
    const body = receiptEditBodySchema.parse(request.body ?? {});
    const card = editReceipt(database, {
      receiptId: id,
      changes: {
        ...(body.mediaTypeId !== undefined && { mediaTypeId: body.mediaTypeId }),
        ...(body.quantity !== undefined && { quantity: body.quantity }),
        ...(body.projectId !== undefined && { projectId: body.projectId }),
        ...(body.naming !== undefined && { naming: optionalTextToNullable(body.naming) }),
        ...(body.intakeDate !== undefined && { intakeDate: body.intakeDate }),
        ...(body.intakeNote !== undefined && { intakeNote: optionalTextToNullable(body.intakeNote) }),
        ...(body.handoverDate !== undefined && { handoverDate: body.handoverDate }),
        ...(body.handoverNote !== undefined && { handoverNote: optionalTextToNullable(body.handoverNote) }),
      },
      // Attribution is automatic and trusted (issue #28): the change-log
      // rows carry the correcting administrator, never an id from the body.
      author: requireAuthenticatedMember(request),
    });
    return reply.status(200).send(card);
  });

  app.post('/api/receipts/:id/handover', { preHandler: requireMember }, async (request, reply) => {
    const { id } = receiptIdParamsSchema.parse(request.params);
    const body = handoverBodySchema.parse(request.body ?? {});
    // The business date and the author are set by the server, never taken
    // from the form (issue #25).
    const card = handOverReceipt(database, {
      receiptId: id,
      handoverDate: todayInMoscow(),
      handoverNote: optionalTextToNullable(body.handoverNote),
      author: requireAuthenticatedMember(request),
    });
    return reply.status(200).send(card);
  });

  app.post('/api/receipts/own-media', { preHandler: requireMember }, async (request, reply) => {
    if (!request.isMultipart()) {
      throw new HttpError(
        415,
        'unsupported_media_type',
        'The own-media form expects a multipart/form-data request',
      );
    }

    const { fields, photoBytes } = await collectCardMultipartForm(request);
    const form = ownMediaFormSchema.parse(fields);

    // One «now» per request: the business date stamps the card and selects
    // the photo's year-month folder, the same rule as the intake route.
    const handoverDate = todayInMoscow();

    // The photo is optional for own media (decision #7): when absent the
    // card stores no photo path.
    const photoPath =
      photoBytes === null ? null : storeValidatedPhoto(photoStorageDirectory, handoverDate, photoBytes);

    const card = createCardWithPhotoRollback(photoStorageDirectory, photoPath, () =>
      createOwnMediaReceipt(database, {
        mediaTypeId: form.mediaTypeId,
        quantity: form.quantity,
        projectId: form.projectId,
        handoverNote: optionalTextToNullable(form.handoverNote),
        handoverDate,
        photoPath,
        author: requireAuthenticatedMember(request),
      }),
    );
    return reply.status(201).send(card);
  });
}