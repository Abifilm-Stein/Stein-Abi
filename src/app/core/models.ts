import { Category, Grade } from './config';

export type ReviewStatus = 'neu' | 'gesichtet' | 'verwendet' | 'aussortiert';

export const REVIEW_STATUS_LABELS: Record<ReviewStatus, string> = {
  neu: 'Neu',
  gesichtet: 'Gesichtet',
  verwendet: 'Im Film verwendet',
  aussortiert: 'Aussortiert',
};

/** What the team may say about a status towards the person who uploaded. */
export const REVIEW_STATUS_HINTS: Record<ReviewStatus, string> = {
  neu: 'Noch nicht angesehen',
  gesichtet: 'Vom Team angesehen',
  verwendet: 'Im Film verwendet',
  aussortiert: 'Passt nicht in den Film',
};

export type MediaType = 'image' | 'video';

/**
 * The metadata the upload form collects.
 *
 * Applies to every file of one upload batch: the form is filled once, and
 * each file gets its own record carrying a copy. One document per file means
 * every object holds its own consent record, which is what makes a single
 * file withdrawable on its own.
 */
export interface MediaMetadata {
  category: Category;
  /** School year the material is from -- see GRADES in `config.ts`. */
  grade: Grade;
  description: string;
  consentPersons: boolean;
  consentPrivacy: boolean;
}

/** An open withdrawal request, mirrored onto the media item. */
export interface OpenWithdrawal {
  id: string;
  reason: string;
  createdAt: string;
}

/** One uploaded file. */
export interface MediaItem extends MediaMetadata {
  id: string;
  userId: string;
  type: MediaType;
  title: string;
  fileSize: number;
  createdAt: string;
  likes: number;
  uploaderName: string;
  uploaderClass: string;
  /** Which version of the consent wording was actually agreed to. */
  consentVersion: string;
  /** When both consents were given (server time, ISO 8601, UTC). */
  consentAt?: string;
  reviewStatus: ReviewStatus;
  openWithdrawal?: OpenWithdrawal | null;
  /** Who is shown in the photo (not the uploader). Set and checked by the team. */
  subjectAccountId?: string | null;
  subjectNumber?: number | null;
  subjectStatus?: SubjectStatus | null;
}

/**
 * vorgeschlagen: a guess that still has to be checked. bestaetigt: the team
 * checked it, only then does the person see the photo. keine: checked, nobody
 * can be assigned. abgelehnt: the suggestion was wrong, it will be looked at again.
 */
export type SubjectStatus = 'vorgeschlagen' | 'bestaetigt' | 'keine' | 'abgelehnt';

/** What the team sends to say who is shown in a photo. */
export type SubjectInput =
  | { listNumber: number; confirm: boolean }
  | { accountId: string; confirm: boolean }
  | { none: true }
  | { reject: true };

/** A confirmed photo of the signed-in person. */
export interface PortraitItem {
  id: string;
  type: MediaType;
  createdAt: string;
}

/** What the team still has to do for one photo. */
export function subjectState(item: Pick<MediaItem, 'subjectStatus'>): 'offen' | SubjectStatus {
  return item.subjectStatus ?? 'offen';
}

/** What the client sends to register a finished upload. */
export interface MediaDraft extends MediaMetadata {
  storagePath: string;
  title: string;
}

export type WithdrawalStatus = 'offen' | 'erledigt' | 'zurueckgenommen';

export const WITHDRAWAL_STATUS_LABELS: Record<WithdrawalStatus, string> = {
  offen: 'Offen',
  erledigt: 'Erledigt, Datei gelöscht',
  zurueckgenommen: 'Von der Person zurückgenommen',
};

/**
 * A request to remove one file.
 *
 * There is deliberately no 'abgelehnt' status: withdrawing consent under
 * Art. 7(3) GDPR cannot be refused, so this workflow coordinates the removal
 * rather than deciding whether it happens.
 */
export interface WithdrawalRequest {
  id: string;
  mediaId: string;
  userId: string;
  uploaderName: string;
  uploaderClass: string;
  title: string;
  reason: string;
  status: WithdrawalStatus;
  createdAt: string;
  resolvedAt?: string;
  resolutionNote?: string;
}

/** One row of the team's account overview. */
/** What happened to the mail with the new code. */
export type CodeMailStatus = 'gesendet' | 'keine_adresse' | 'nicht_eingerichtet' | 'zu_oft' | 'fehlgeschlagen';

/**
 * Answer to "Neuer Code". The new code itself never reaches the team: it goes
 * by e-mail to the account's own address. If the mail could not go out, nothing
 * was changed and the old code still works.
 */
export interface CodeReset {
  mail: CodeMailStatus;
  /** Masked address the mail went to (or should have gone to); null if none. */
  mailTo: string | null;
}

export interface AccountSummary {
  id: string;
  name: string;
  schoolClass: string;
  revoked: boolean;
  createdAt: string;
  /** null = has never signed in. */
  lastSeenAt: string | null;
  /** ISO time until which the team has lifted the upload limit; null = no grant. */
  unlimitedUntil: string | null;
  /** Number on the attendance list (and on the number plate in the portrait). */
  listNumber: number | null;
  /** Address for the code mail, masked ("m***@gmail.com"); null = none stored. The full address never reaches the browser. */
  emailMasked: string | null;
  /** Team user and time when the team typed the address in; null for addresses that came with the account. */
  emailSetBy: string | null;
  emailSetAt: string | null;
  /** Photos of this person the team has confirmed / only suggested. */
  portraitConfirmed: number;
  portraitProposed: number;
  photos: number;
  videos: number;
  bytes: number;
}
