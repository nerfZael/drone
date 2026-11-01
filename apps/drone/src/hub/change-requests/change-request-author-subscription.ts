/**
 * What a change request's own chat hears about its request: comments to answer, stack changes to
 * check, and the merge or close that ends it. The same whether the chat made the request itself
 * or someone made it from the Hub UI for that chat.
 */
export const CHANGE_REQUEST_AUTHOR_EVENTS = [
  'change_request.comment.created',
  'change_request.comment.edited',
  'change_request.stack_updated',
  'change_request.merged',
  'change_request.closed',
] as const;

export const CHANGE_REQUEST_AUTHOR_SUBSCRIPTION_INTENT =
  'You created this change request. When someone comments, or edits a comment (the event has the old and new text), read it with list_change_request_comments and address it: change the code and refresh the request, reply, or resolve the thread. When the stack changes it (a request stacked on it landed, or the one it was stacked on landed and it moved), check that it still builds and its diff is right. When it is merged or closed, continue or wrap up the work it was part of.';
