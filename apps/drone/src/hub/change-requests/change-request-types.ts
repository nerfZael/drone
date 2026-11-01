export type {
  ChangeRequestActivity,
  ChangeRequestFollowSource,
  ChangeRequestActor,
  ChangeRequestAssessment,
  ChangeRequestChanges,
  ChangeRequestComment,
  ChangeRequestCommentAnchor,
  ChangeRequestCommentVersion,
  ChangeRequestCommentInput,
  ChangeRequestCheckoutRef,
  ChangeRequestCheckoutView,
  ChangeRequestCreateInput,
  ChangeRequestDestination,
  ChangeRequestFileChange,
  ChangeRequestGate,
  ChangeRequestGithubMirrorRecord,
  ChangeRequestGithubMirrorState,
  ChangeRequestGithubMirrorView,
  ChangeRequestLanding,
  ChangeRequestLandingMethod,
  ChangeRequestLandingOption,
  ChangeRequestLandingStatus,
  ChangeRequestLineStats,
  ChangeRequestLocation,
  ChangeRequestPolicyView,
  ChangeRequestRecord,
  ChangeRequestRevision,
  ChangeRequestRevisionOrigin,
  ChangeRequestRevisionView,
  ChangeRequestSource,
  ChangeRequestSourceCommit,
  ChangeRequestStatus,
  ChangeRequestThreadView,
  ChangeRequestUpdateInput,
  ChangeRequestView,
} from '@drone/hub-model';

import type { ChangeRequestRevision } from '@drone/hub-model';

export type ChangeRequestRevisionRecord = ChangeRequestRevision & {
  requestId: string;
  /** Review-store ref of the snapshot commit. */
  snapshotRef: string;
  /** Review-store ref of the captured source head; keeps the worker's history. */
  sourceRef: string;
};
