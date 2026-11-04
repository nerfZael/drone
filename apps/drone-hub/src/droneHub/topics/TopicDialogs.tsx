import React from 'react';
import { TopicChooser } from './TopicChooser';
import { TopicDeleteDialog } from './TopicDeleteDialog';
import { TopicNewAgentDialog } from './TopicNewAgent';
import { TopicContextSync } from './TopicContextSync';

/** The Topic dialogs (and the current-Topic tracking), mounted once at the app's root so any window can open them, sidebar shown or not. */
export function TopicDialogs() {
  return (
    <>
      <TopicChooser />
      <TopicNewAgentDialog />
      <TopicDeleteDialog />
      <TopicContextSync />
    </>
  );
}
