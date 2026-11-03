import { describe, expect, test } from 'bun:test';
import { issueNumberFromLink, linkifyIssueReferences } from '../src/droneHub/issues/issue-links';

describe('issue references in Markdown', () => {
  test('bare I-12 becomes a link; code, links, paths and words stay as they are', () => {
    expect(linkifyIssueReferences('See I-12, and I-3.')).toBe('See [I-12](issue://12), and [I-3](issue://3).');
    expect(linkifyIssueReferences('Already [I-12](issue://12) and [the bug](https://x/I-9)')).toBe('Already [I-12](issue://12) and [the bug](https://x/I-9)');
    expect(linkifyIssueReferences('Run `fix I-4` first')).toBe('Run `fix I-4` first');
    expect(linkifyIssueReferences('```\nI-5 in code\n```\nI-6 outside')).toBe('```\nI-5 in code\n```\n[I-6](issue://6) outside');
    expect(linkifyIssueReferences('path/I-7 and API-8 and I-9x')).toBe('path/I-7 and API-8 and I-9x');
    expect(linkifyIssueReferences('no references here')).toBe('no references here');
  });

  test('issue:// links name an issue', () => {
    expect(issueNumberFromLink('issue://12')).toBe(12);
    expect(issueNumberFromLink('https://example.com')).toBeNull();
  });
});
