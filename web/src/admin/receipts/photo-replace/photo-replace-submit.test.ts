import { describe, expect, it } from 'vitest';
import { ApiError, type ApiClient } from '../../../api/api-client.js';
import { buildPhotoReplacementForm, submitPhotoReplacement } from './photo-replace-submit.js';

/**
 * Ticket #56 (spec #20): the replacement submission contract at the
 * pure seam — the multipart payload and the endpoint. The server route
 * POST /api/receipts/:id/photo (server/src/routes/receipts-photo.ts)
 * accepts exactly one file part named "photo" and rejects any other
 * part name (pinned by server/test/receipts-photo-replace.test.ts);
 * these tests pin the client side of that contract with a recording
 * fake client (decision #15: no test reaches the network).
 */

/** Builds a small png-named File for the payload assertions. */
function pngFile(): File {
  return new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a])], 'snapshot.png', {
    type: 'image/png',
  });
}

/** The request a fake ApiClient recorded. */
interface RecordedRequest {
  readonly path: string;
  readonly init: RequestInit | undefined;
}

/**
 * Builds a recording ApiClient fake: request resolves to the given
 * answer (or rejects with it) and records every call.
 *
 * @param answer The value request resolves with, or the error to reject with.
 * @returns The fake client and the request log.
 */
function recordingApiClient(answer: unknown): { apiClient: ApiClient; requests: RecordedRequest[] } {
  const requests: RecordedRequest[] = [];
  const apiClient: ApiClient = {
    async request<T>(path: string, init?: RequestInit): Promise<T> {
      requests.push({ path, init });
      if (answer instanceof Error) {
        throw answer;
      }
      return answer as T;
    },
    async requestBlob(): Promise<Blob> {
      throw new Error('requestBlob is not part of this seam');
    },
  };
  return { apiClient, requests };
}

describe('buildPhotoReplacementForm', () => {
  it('carries exactly one part named photo with the file intact', () => {
    const photo = pngFile();
    const form = buildPhotoReplacementForm(photo);

    expect(Array.from(form.keys())).toEqual(['photo']);
    const attached = form.get('photo');
    expect(attached).toBeInstanceOf(File);
    expect((attached as File).name).toBe('snapshot.png');
    expect((attached as File).size).toBe(photo.size);
  });
});

describe('submitPhotoReplacement', () => {
  it('posts the multipart payload to the card photo endpoint', async () => {
    const { apiClient, requests } = recordingApiClient({ id: 42 });

    await submitPhotoReplacement(apiClient, 42, pngFile());

    expect(requests).toHaveLength(1);
    const [recorded] = requests;
    expect(recorded?.path).toBe('/api/receipts/42/photo');
    expect(recorded?.init?.method).toBe('POST');
    const body = recorded?.init?.body;
    expect(body).toBeInstanceOf(FormData);
    expect(Array.from((body as FormData).keys())).toEqual(['photo']);
  });

  it('propagates the server error untouched so the sheet can map it', async () => {
    const serverError = new ApiError(413, 'photo_too_large', 'Photo must be 10485760 bytes or smaller');
    const { apiClient } = recordingApiClient(serverError);

    await expect(submitPhotoReplacement(apiClient, 42, pngFile())).rejects.toBe(serverError);
  });
});