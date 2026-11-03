export const CHANGE_REQUEST_MANAGE_TOOL_NAMES = [
  'create_change_request',
  'close_change_request',
  'revert_change_request',
] as const;

/** Comment tools; the only writes a change request's own agent chats get. */
export const CHANGE_REQUEST_COMMENT_TOOL_NAMES = [
  'comment_on_change_request',
  'resolve_change_request_thread',
  'edit_change_request_comment',
  'delete_change_request_comment',
] as const;

export const CHANGE_REQUEST_PUBLIC_UPDATE_TOOL_NAMES = [
  'update_change_request',
  'update_change_request_from_review',
  'comment_on_change_request',
  'resolve_change_request_thread',
  'edit_change_request_comment',
  'delete_change_request_comment',
] as const;

/** Commit or stage into a checkout; the Hub checks the chat's write access to that checkout. */
export const CHANGE_REQUEST_LAND_TOOL_NAME = 'land_change_request' as const;

/** Squash-merge to origin; needs the chat's "Merge to origin" permission. */
export const CHANGE_REQUEST_MERGE_TOOL_NAME = 'merge_change_request' as const;

/** Open or update the request's pull request; needs the chat's "Publish PRs" permission. */
export const CHANGE_REQUEST_PUBLISH_TOOL_NAME = 'publish_change_request' as const;

export const CHANGE_REQUEST_PUBLIC_REVIEW_TOOL_NAMES = [
  'get_change_request',
  'list_change_request_revisions',
  'get_change_request_changes',
  'get_change_request_diff',
  'prepare_change_request_review',
  'list_repository_checkouts',
  'list_change_request_comments',
  'read_change_request_home_file',
] as const;

export const CHANGE_REQUEST_MCP_TOOL_NAMES = [
  ...CHANGE_REQUEST_PUBLIC_REVIEW_TOOL_NAMES,
  ...CHANGE_REQUEST_PUBLIC_UPDATE_TOOL_NAMES,
  ...CHANGE_REQUEST_MANAGE_TOOL_NAMES,
  CHANGE_REQUEST_LAND_TOOL_NAME,
  CHANGE_REQUEST_MERGE_TOOL_NAME,
  CHANGE_REQUEST_PUBLISH_TOOL_NAME,
] as const;

export const CHANGE_REQUEST_WRITE_SCOPED_TOOL_NAMES = [
  ...CHANGE_REQUEST_MANAGE_TOOL_NAMES,
  CHANGE_REQUEST_LAND_TOOL_NAME,
  CHANGE_REQUEST_MERGE_TOOL_NAME,
  CHANGE_REQUEST_PUBLISH_TOOL_NAME,
] as const;
export const CHANGE_REQUEST_CHAT_WRITE_TOOL_NAMES = [
  ...CHANGE_REQUEST_MANAGE_TOOL_NAMES,
  CHANGE_REQUEST_LAND_TOOL_NAME,
] as const;
export const CHANGE_REQUEST_CHAT_EXECUTE_TOOL_NAMES = [
  CHANGE_REQUEST_MERGE_TOOL_NAME,
  CHANGE_REQUEST_PUBLISH_TOOL_NAME,
] as const;
