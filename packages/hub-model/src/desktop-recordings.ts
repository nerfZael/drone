export type RecordingSource = 'microphone' | 'system';
export type RecordingSegment = {
  start: number;
  end: number;
  text: string;
  source: RecordingSource;
  speakerId: string;
  /** A microphone line that repeats the desktop transcript: speaker bleed, kept but hidden. */
  echo?: boolean;
};

export type DesktopRecording = {
  schemaVersion: 1;
  id: string;
  title: string;
  startedAt: string;
  durationSeconds: number;
  status: 'recording' | 'processing' | 'complete' | 'failed';
  keepAudio: boolean;
  liveTranscription: boolean;
  audioFiles: string[];
  segments: RecordingSegment[];
  previewSegments: RecordingSegment[];
  previewChunks: number;
  error: string | null;
  captureError?: string;
  previewError?: string;
  warnings: string[];
  providers: { microphone: string; system: string };
  /** Whether the microphone was transcribed from the echo-cancelled track. */
  echoCancelled?: boolean;
  processingStage?: 'microphone' | 'speakers';
  updatedAt: string;
};

export type DesktopRecordingSummary = Omit<DesktopRecording, 'segments' | 'previewSegments'> & {
  relativePath: string;
  inHomeFiles: boolean;
  speakerCount: number;
};

export type DesktopRecordingStatus = {
  supported: boolean;
  busy: boolean;
  id: string | null;
  startedAt: number | null;
  microphone: string;
  system: string;
  echoCancelled: boolean;
  error: string;
};
