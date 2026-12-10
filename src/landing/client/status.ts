import type { FileStatus, MirrorStatus } from "./types.ts";

export const FILE_STATUS_LABEL: Record<FileStatus, string> = {
  pending: "Pending",
  queued: "Queued",
  hashing: "Hashing...",
  checking: "Checking...",
  signing: "Signing...",
  uploading: "Uploading",
  done: "Uploaded",
  exists: "Already exists",
  skipped: "Skipped",
  retrying: "Retrying...",
  error: "Error",
};

export const MIRROR_STATUS_LABEL: Record<MirrorStatus, string> = {
  pending: "Pending",
  queued: "Queued",
  signing: "Signing...",
  mirroring: "Mirroring...",
  done: "Mirrored",
  exists: "Already exists",
  retrying: "Retrying...",
  error: "Error",
};

export const STATUS_COLOR: Record<string, string> = {
  pending: "bg-line text-ink",
  queued: "bg-line text-ink",
  hashing: "bg-blue-50 text-blue-800",
  checking: "bg-blue-50 text-blue-800",
  signing: "bg-purple-100 text-purple-800",
  uploading: "bg-blue-50 text-blue-800",
  mirroring: "bg-blue-50 text-blue-800",
  done: "bg-green-100 text-green-800",
  exists: "bg-teal-100 text-teal-800",
  skipped: "bg-amber-100 text-amber-800",
  retrying: "bg-blue-50 text-blue-800",
  error: "bg-red-100 text-red-800",
};
