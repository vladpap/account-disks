import { describe, expect, it } from 'vitest';
import { parseProjectIdFromPath } from './current-project.js';

/**
 * Story 16 (issue #45): the intake sheet opened from the open project
 * screen pre-fills the project. The sheet lives beside the router (the
 * frame mounts ActionOverlays next to the routes), so it reads the route
 * from the location path; this pure parser turns that path into the
 * project id or null.
 */

describe('parseProjectIdFromPath', () => {
  it('reads the project id from the project route', () => {
    expect(parseProjectIdFromPath('/project/12')).toBe(12);
  });

  it('returns null on the main screen path', () => {
    expect(parseProjectIdFromPath('/')).toBeNull();
  });

  it('returns null for a non-numeric project id', () => {
    expect(parseProjectIdFromPath('/project/abc')).toBeNull();
  });

  it('returns null for ids below 1 (the server rule)', () => {
    expect(parseProjectIdFromPath('/project/0')).toBeNull();
  });

  it('returns null for deeper or unrelated paths', () => {
    expect(parseProjectIdFromPath('/project/12/cards')).toBeNull();
    expect(parseProjectIdFromPath('/projects/12')).toBeNull();
  });

  it('ignores a trailing slash', () => {
    expect(parseProjectIdFromPath('/project/12/')).toBe(12);
  });
});