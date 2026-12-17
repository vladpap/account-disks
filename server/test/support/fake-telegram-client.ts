/**
 * In-memory TelegramClient fake for tests (issue #33).
 *
 * The seam agreed in issue #18 (Testing Decisions): tests run the
 * application with a substituted Telegram client and never talk to real
 * Telegram (decision #15). The fake records every call so tests can assert
 * on behaviour, and exposes the knobs the later tickets need:
 * - issue #35 (membership enforcement): setMembershipResult,
 *   failNextMembershipCheck for the fail-closed path;
 * - issue #36 (outbox sender): sentPhotoMessages and sentTextMessages
 *   recording what the sender delivered;
 * - issues #36/#37 (outbox sender): failNextSend and failNextSends for
 *   429 retries, failure handling, and the MAX_SEND_ATTEMPTS bound.
 */
import type {
  GroupPhotoMessage,
  SentTelegramMessage,
  TelegramClient,
} from '../../src/telegram/client.js';

/**
 * Starting value of the fake's increasing message ids; exported so tests
 * can assert the exact id a send received without duplicating the number.
 */
export const FIRST_FAKE_MESSAGE_ID = 1000;

/** A photo message the fake was asked to send, recorded in call order. */
export interface RecordedPhotoMessage {
  /** The local photo path the sender passed. */
  photoPath: string;
  /** The caption line the sender passed. */
  caption: string;
}

/** The fake Telegram client, with recording and test controls. */
export interface FakeTelegramClient extends TelegramClient {
  /** Every photo message sent so far, in call order. */
  readonly sentPhotoMessages: RecordedPhotoMessage[];
  /**
   * Caption of every caption-only message sent so far, in call order
   * (issue #36): own-media events without a photo travel as text.
   */
  readonly sentTextMessages: string[];
  /** Every user id whose group-chat membership was checked, in call order. */
  readonly membershipChecks: number[];
  /**
   * Sets the membership answer every later check returns.
   *
   * @param isMember The answer; defaults to true (the user is in the chat).
   */
  setMembershipResult(isMember: boolean): void;
  /**
   * Makes the next membership check throw the given error instead of
   * answering; used to exercise the fail-closed path (issue #35): a check
   * that fails must reject the action, never open access.
   *
   * The failed check is still recorded in membershipChecks — the attempt
   * happened, so tests can assert it.
   *
   * @param error The error the next isUserInGroupChat call throws.
   */
  failNextMembershipCheck(error: Error): void;
  /**
   * Makes the next send throw the given error instead of succeeding;
   * used to exercise 429 retries and failure handling (issue #37).
   *
   * @param error The error the next sendPhotoMessage or sendTextMessage
   *   call throws.
   */
  failNextSend(error: Error): void;
  /**
   * Makes the next `failureCount` sends throw the given error, after which
   * sends succeed again; used to reach the MAX_SEND_ATTEMPTS bound and the
   * `failed` finalization of issue #37 while the final-failure notice (a
   * later send) still goes through.
   *
   * @param failureCount How many upcoming send calls must fail.
   * @param error The error each of those calls throws.
   */
  failNextSends(failureCount: number, error: Error): void;
}

/**
 * Creates a fresh fake Telegram client.
 *
 * @returns A client that records calls, answers membership checks with
 *   true until told otherwise, and sends messages with increasing ids.
 */
export function createFakeTelegramClient(): FakeTelegramClient {
  const sentPhotoMessages: RecordedPhotoMessage[] = [];
  const sentTextMessages: string[] = [];
  const membershipChecks: number[] = [];
  let membershipResult = true;
  let queuedMembershipCheckError: Error | null = null;
  /** Errors upcoming send calls must throw, in call order (issue #37). */
  const queuedSendErrors: Error[] = [];
  let nextMessageId = FIRST_FAKE_MESSAGE_ID;

  /**
   * Takes the next queued error, if any, so a send either fails exactly as
   * the test arranged or succeeds.
   *
   * @returns The error to throw, or null when the fake must send.
   */
  function takeQueuedSendError(): Error | null {
    return queuedSendErrors.length > 0 ? queuedSendErrors.shift()! : null;
  }

  return {
    sentPhotoMessages,
    sentTextMessages,
    membershipChecks,
    setMembershipResult(isMember: boolean): void {
      membershipResult = isMember;
    },
    failNextMembershipCheck(error: Error): void {
      queuedMembershipCheckError = error;
    },
    failNextSend(error: Error): void {
      queuedSendErrors.push(error);
    },
    failNextSends(failureCount: number, error: Error): void {
      for (let index = 0; index < failureCount; index += 1) {
        queuedSendErrors.push(error);
      }
    },
    async isUserInGroupChat(telegramUserId: number): Promise<boolean> {
      // Record the attempt even when it fails, so fail-closed tests can
      // assert the check actually ran.
      membershipChecks.push(telegramUserId);
      if (queuedMembershipCheckError !== null) {
        const errorToThrow = queuedMembershipCheckError;
        queuedMembershipCheckError = null;
        throw errorToThrow;
      }
      return membershipResult;
    },
    async sendPhotoMessage(message: GroupPhotoMessage): Promise<SentTelegramMessage> {
      const queuedError = takeQueuedSendError();
      if (queuedError !== null) {
        throw queuedError;
      }
      sentPhotoMessages.push({ photoPath: message.photoPath, caption: message.caption });
      const messageId = nextMessageId;
      nextMessageId += 1;
      return { messageId };
    },
    async sendTextMessage(caption: string): Promise<SentTelegramMessage> {
      const queuedError = takeQueuedSendError();
      if (queuedError !== null) {
        throw queuedError;
      }
      sentTextMessages.push(caption);
      const messageId = nextMessageId;
      nextMessageId += 1;
      return { messageId };
    },
  };
}