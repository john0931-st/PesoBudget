import {
  collection,
  deleteDoc,
  doc,
  getDocFromServer,
  getDocs,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  where,
  type Unsubscribe,
} from 'firebase/firestore';
import { GoogleAuthProvider, signInWithPopup, signOut, type User } from 'firebase/auth';
import {
  auth,
  db,
  getGoogleOAuthAccessToken,
  googleProvider,
  handleFirestoreError,
  OperationType,
  setGoogleOAuthAccessToken,
} from '../firebase';
import type {
  AdminUserRecord,
  CloudBackupRecord,
  MonthData,
  SuggestionCategory,
  SuggestionStatus,
  UserAccessStatus,
  UserRole,
  UserSecurityProfile,
  UserSuggestionRecord,
} from '../types/budget';
import { getCloudBackups, saveCloudBackups } from './securityService';
import { normalizeMonthsTabOrder } from '../utils/computation';

export const ADMIN_EMAIL = 'archiejp21@gmail.com';

export function isDeveloperAdminEmail(email?: string | null): boolean {
  return String(email || '').trim().toLowerCase() === ADMIN_EMAIL;
}

const inFlightProfileEnsure = new Map<
  string,
  Promise<{ role: UserRole; status: UserAccessStatus; otpVerifiedAt?: string }>
>();
const inFlightSheetSync = new Map<string, Promise<number>>();

function stripUndefined<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map((item) => stripUndefined(item)) as unknown as T;
  }
  if (value !== null && typeof value === 'object') {
    const cleaned: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v !== undefined) {
        cleaned[k] = stripUndefined(v);
      }
    }
    return cleaned as T;
  }
  return value;
}

function sanitizeId(raw: string, maxLen = 64): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, maxLen);
  return cleaned || `sheet_${Date.now()}`;
}

function sanitizeMonthPayload(month: MonthData, ownerUid: string) {
  const safeId = sanitizeId(month.id || '2026-10', 64);
  const safeName = (month.name || safeId).slice(0, 80);
  const safeTitle = month.sheetTitle ? String(month.sheetTitle).slice(0, 120) : undefined;
  const safeYear =
    typeof month.year === 'number' && month.year >= 2000 && month.year <= 2100
      ? month.year
      : 2026;
  const safeRowOrder = Array.isArray(month.rowOrder)
    ? month.rowOrder.slice(0, 100).map((id) => String(id).slice(0, 64))
    : undefined;

  const base: Record<string, unknown> = {
    ownerUid,
    id: safeId,
    name: safeName,
    year: safeYear,
    salaryBreakdown: stripUndefined(month.salaryBreakdown),
    rows: stripUndefined(month.rows),
    clientUpdatedAt: String(month.updatedAt || new Date().toISOString()).slice(0, 40),
  };

  if (safeTitle !== undefined) base.sheetTitle = safeTitle;
  if (
    typeof month.sortOrder === 'number' &&
    Number.isFinite(month.sortOrder) &&
    month.sortOrder >= -1000 &&
    month.sortOrder <= 10000
  ) {
    base.sortOrder = Math.round(month.sortOrder);
  }
  if (safeRowOrder !== undefined) base.rowOrder = safeRowOrder;
  if (month.columnHeaders !== undefined) {
    base.columnHeaders = stripUndefined(month.columnHeaders);
  }

  return { safeId, payload: base };
}

const OTP_VERIFIED_EMAIL_KEY = 'pesobudget_otp_verified_email_v1';
let pendingOtpChallengeActive = false;

export function setOtpChallengeActive(active: boolean): void {
  pendingOtpChallengeActive = active;
}

export function isOtpChallengeActive(): boolean {
  return pendingOtpChallengeActive;
}

export function markEmailOtpVerifiedLocally(
  email: string,
  verifiedAt: string,
  uid?: string | null
): void {
  try {
    localStorage.setItem(
      OTP_VERIFIED_EMAIL_KEY,
      JSON.stringify({
        uid: uid ? String(uid) : undefined,
        email: email.trim().toLowerCase(),
        verifiedAt,
      })
    );
  } catch {
    // ignore storage errors
  }
}

export function clearLocalEmailOtpVerification(): void {
  try {
    localStorage.removeItem(OTP_VERIFIED_EMAIL_KEY);
  } catch {
    // ignore storage errors
  }
}

export function isEmailOtpVerifiedLocally(
  email?: string | null,
  uid?: string | null
): boolean {
  if (!email) return false;
  try {
    const raw = localStorage.getItem(OTP_VERIFIED_EMAIL_KEY);
    if (!raw) return false;
    const parsed = JSON.parse(raw) as {
      uid?: string;
      email?: string;
      verifiedAt?: string;
    };
    const uidMatches =
      !uid || !parsed.uid ? Boolean(parsed.uid) === Boolean(uid) : parsed.uid === uid;
    return (
      Boolean(parsed.verifiedAt) &&
      uidMatches &&
      String(parsed.email || '').toLowerCase() === email.trim().toLowerCase()
    );
  } catch {
    return false;
  }
}

/**
 * Step 1 of strict Google Sign-In: opens the Google chooser popup and retrieves
 * the Firebase User without completing app session activation until the Gmail OTP succeeds.
 */
export async function beginGoogleSignInPopup(): Promise<User> {
  if (typeof window !== 'undefined' && window.location.protocol === 'file:') {
    throw new Error(
      'Google Sign-In requires http:// or https://. Open the web link when online to enable cloud sync.'
    );
  }
  setOtpChallengeActive(true);
  try {
    const result = await signInWithPopup(auth, googleProvider);
    const oauthCredential = GoogleAuthProvider.credentialFromResult(result);
    setGoogleOAuthAccessToken(oauthCredential?.accessToken ?? null);
    return result.user;
  } catch (err) {
    setGoogleOAuthAccessToken(null);
    setOtpChallengeActive(false);
    throw err;
  }
}

export type OtpDeliveryMode = 'email' | 'oauth_session_code';
export type OtpDeliveryProvider = 'smtp' | 'resend' | 'gmail_api' | 'oauth_session';

export interface OtpDispatchResult {
  maskedEmail: string;
  expiresInSeconds: number;
  deliveryMode: OtpDeliveryMode;
  provider?: OtpDeliveryProvider;
  smtpConfigured: boolean;
  sessionCode?: string;
}

interface ClientOtpRecord {
  digestHex: string;
  uid: string;
  expiresAt: number;
  lastSentAt: number;
  attempts: number;
}

const clientOtpStore = new Map<string, ClientOtpRecord>();
const clientOtpSessionSecret =
  typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function'
    ? Array.from(crypto.getRandomValues(new Uint8Array(32)))
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('')
    : `${Date.now()}_${Math.random()}`;

function maskEmailAddress(email: string): string {
  const [local, domain] = email.split('@');
  if (!local || !domain) return email;
  if (local.length <= 2) return `${local[0] || '*'}*@${domain}`;
  return `${local.slice(0, 2)}${'*'.repeat(Math.min(6, local.length - 2))}@${domain}`;
}

function generateSecureSixDigitCode(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    const limit = Math.floor(0x100000000 / 900000) * 900000;
    const buf = new Uint32Array(1);
    while (true) {
      crypto.getRandomValues(buf);
      if (buf[0] < limit) {
        return String(100000 + (buf[0] % 900000));
      }
    }
  }
  return String(Math.floor(100000 + Math.random() * 900000));
}

async function computeOtpDigestHex(uid: string, email: string, code: string): Promise<string> {
  const input = `${clientOtpSessionSecret}:${uid}:${email}:${code}`;
  if (typeof crypto !== 'undefined' && crypto.subtle) {
    const bytes = new TextEncoder().encode(input);
    const hashBuffer = await crypto.subtle.digest('SHA-256', bytes);
    return Array.from(new Uint8Array(hashBuffer))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  }
  return input;
}

function constantTimeHexEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

function pruneExpiredClientOtps(): void {
  const now = Date.now();
  for (const [key, record] of clientOtpStore.entries()) {
    if (record.expiresAt <= now) {
      clientOtpStore.delete(key);
    }
  }
}

function encodeUtf8Base64Url(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function sendOtpViaBrowserGmailApi(
  accessToken: string,
  toEmail: string,
  displayName: string,
  code: string
): Promise<boolean> {
  const cleanToken = accessToken.trim();
  if (!cleanToken || /\s/.test(cleanToken) || cleanToken.length < 20 || cleanToken.length > 4096) {
    return false;
  }

  const safeTo = toEmail.replace(/[\r\n<>]/g, '').trim();
  const safeName =
    (displayName || 'there').replace(/[\r\n<>&"']/g, '').trim().slice(0, 120) || 'there';
  const subject = `PesoBudget Verification Code: ${code}`;

  const htmlBody = `
    <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Arial, sans-serif; max-width: 480px; margin: 0 auto; background: #0f172a; color: #f8fafc; padding: 28px; border-radius: 16px; border: 1px solid #1e293b;">
      <div style="font-size: 13px; font-weight: 700; letter-spacing: 0.08em; text-transform: uppercase; color: #34d399; margin-bottom: 8px;">PesoBudget Security</div>
      <h2 style="margin: 0 0 12px; font-size: 20px; color: #ffffff;">Gmail Sign-In Verification Code</h2>
      <p style="margin: 0 0 20px; font-size: 14px; line-height: 1.5; color: #cbd5e1;">
        Hi ${safeName}, use the 6-digit verification code below to confirm your Google account:
      </p>
      <div style="background: #020617; border: 1px solid #10b981; border-radius: 12px; padding: 18px; text-align: center; margin-bottom: 20px;">
        <span style="font-family: 'JetBrains Mono', monospace; font-size: 30px; font-weight: 800; letter-spacing: 0.25em; color: #34d399;">${code}</span>
      </div>
      <p style="margin: 0; font-size: 12px; line-height: 1.5; color: #94a3b8;">
        Expires in 10 minutes. Never share this verification code with anyone.
      </p>
    </div>
  `;

  const mimeMessage = [
    `From: PesoBudget Security <${safeTo}>`,
    `To: ${safeTo}`,
    `Subject: ${subject}`,
    'MIME-Version: 1.0',
    'Content-Type: text/html; charset="UTF-8"',
    '',
    htmlBody,
  ].join('\r\n');

  const raw = encodeUtf8Base64Url(mimeMessage);
  const res = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${cleanToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ raw }),
  });

  if (res.status === 401 || res.status === 403) {
    setGoogleOAuthAccessToken(null);
  }

  return res.ok;
}

/**
 * Step 2 of strict Google Sign-In: generates a cryptographically random 6-digit code
 * in browser memory and emails it directly via the user's Google OAuth Gmail API token
 * (no backend server required), with an OAuth session confirmation fallback if declined.
 */
export async function requestGmailVerificationOtp(
  user: User
): Promise<OtpDispatchResult> {
  pruneExpiredClientOtps();

  const email = (user.email || '').trim().toLowerCase();
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new Error('Google account must have a valid Gmail/email address.');
  }
  if (!user.uid) {
    throw new Error('Google sign-in session is missing a valid user ID.');
  }

  const storeKey = `${user.uid}:${email}`;
  const now = Date.now();
  const existing = clientOtpStore.get(storeKey);
  if (existing && now - existing.lastSentAt < 15_000) {
    const waitSec = Math.ceil((15_000 - (now - existing.lastSentAt)) / 1000);
    throw new Error(`Please wait ${waitSec}s before requesting another code.`);
  }

  const code = generateSecureSixDigitCode();
  const digestHex = await computeOtpDigestHex(user.uid, email, code);
  clientOtpStore.set(storeKey, {
    digestHex,
    uid: user.uid,
    expiresAt: now + 10 * 60 * 1000,
    lastSentAt: now,
    attempts: 0,
  });

  const gmailAccessToken = getGoogleOAuthAccessToken();
  if (gmailAccessToken) {
    try {
      const sent = await sendOtpViaBrowserGmailApi(
        gmailAccessToken,
        email,
        user.displayName || '',
        code
      );
      if (sent) {
        return {
          maskedEmail: maskEmailAddress(email),
          expiresInSeconds: 600,
          deliveryMode: 'email',
          provider: 'gmail_api',
          smtpConfigured: false,
        };
      }
    } catch (err) {
      console.warn('Direct browser Gmail API send failed, using OAuth session confirmation fallback:', err);
    }
  }

  return {
    maskedEmail: maskEmailAddress(email),
    expiresInSeconds: 600,
    deliveryMode: 'oauth_session_code',
    provider: 'oauth_session',
    smtpConfigured: false,
    sessionCode: code,
  };
}

/**
 * Step 3 of strict Google Sign-In: verifies the 6-digit code against the in-memory Web Crypto digest.
 */
export async function verifyGmailOtpCode(
  user: User,
  code: string
): Promise<{ verifiedAt: string; verificationToken: string }> {
  pruneExpiredClientOtps();

  const email = (user.email || '').trim().toLowerCase();
  const cleanCode = String(code || '').replace(/\D/g, '').trim();
  if (!email || !user.uid || cleanCode.length !== 6) {
    throw new Error('Enter the 6-digit verification code.');
  }

  const storeKey = `${user.uid}:${email}`;
  const record = clientOtpStore.get(storeKey);
  if (!record) {
    throw new Error('No active verification code found. Please request a new code.');
  }

  if (record.expiresAt <= Date.now()) {
    clientOtpStore.delete(storeKey);
    throw new Error('Verification code expired. Please send a new code.');
  }

  if (record.attempts >= 5) {
    clientOtpStore.delete(storeKey);
    throw new Error('Too many invalid attempts. Request a fresh verification code.');
  }

  const candidateHex = await computeOtpDigestHex(user.uid, email, cleanCode);
  if (!constantTimeHexEqual(record.digestHex, candidateHex)) {
    record.attempts += 1;
    const remaining = Math.max(0, 5 - record.attempts);
    throw new Error(
      remaining > 0
        ? `Incorrect verification code. ${remaining} attempt(s) remaining.`
        : 'Too many invalid attempts. Request a fresh code.'
    );
  }

  clientOtpStore.delete(storeKey);
  const verifiedAt = new Date().toISOString();
  const verificationToken = await computeOtpDigestHex(user.uid, email, verifiedAt);
  return {
    verifiedAt,
    verificationToken,
  };
}

export async function completeGoogleSignInWithOtp(
  user: User,
  otpVerifiedAt: string
): Promise<{ role: UserRole; status: UserAccessStatus; otpVerifiedAt?: string }> {
  markEmailOtpVerifiedLocally(user.email || '', otpVerifiedAt, user.uid);
  setOtpChallengeActive(false);
  return ensureUserProfileDoc(user, {
    autoBackupEnabled: true,
    autoRestoreEnabled: true,
    otpVerifiedAt,
    markLogin: true,
  });
}

export async function signOutFirebase(): Promise<void> {
  clientOtpStore.clear();
  setOtpChallengeActive(false);
  setGoogleOAuthAccessToken(null);
  clearLocalEmailOtpVerification();
  await signOut(auth);
}

export async function ensureUserProfileDoc(
  user: User,
  prefs?: {
    autoBackupEnabled?: boolean;
    autoRestoreEnabled?: boolean;
    otpVerifiedAt?: string;
    markLogin?: boolean;
  }
): Promise<{ role: UserRole; status: UserAccessStatus; otpVerifiedAt?: string }> {
  const existingPromise = inFlightProfileEnsure.get(user.uid);
  if (existingPromise && !prefs) {
    return existingPromise;
  }

  const run = (async (): Promise<{
    role: UserRole;
    status: UserAccessStatus;
    otpVerifiedAt?: string;
  }> => {
    const userPath = `users/${user.uid}`;
    const userRef = doc(db, 'users', user.uid);
    const safeEmail = (user.email || '').slice(0, 254);
    const safeName = (user.displayName || safeEmail.split('@')[0] || 'User').slice(0, 120);
    const safePhoto = (user.photoURL || '').slice(0, 500);
    const adminUser = isDeveloperAdminEmail(safeEmail);
    const nowIso = new Date().toISOString().slice(0, 40);

    let existingSnap;
    try {
      existingSnap = await getDocFromServer(userRef);
    } catch (err) {
      handleFirestoreError(err, OperationType.GET, userPath);
    }

    if (!existingSnap.exists()) {
      const initialRole: UserRole = adminUser ? 'admin' : 'user';
      const initialStatus: UserAccessStatus = adminUser ? 'approved' : 'pending';
      const createData: Record<string, unknown> = {
        uid: user.uid,
        email: safeEmail,
        displayName: safeName,
        role: initialRole,
        status: initialStatus,
        autoBackupEnabled: prefs?.autoBackupEnabled ?? true,
        autoRestoreEnabled: prefs?.autoRestoreEnabled ?? true,
        lastLoginAt: nowIso,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      };
      if (safePhoto) createData.photoUrl = safePhoto;
      if (prefs?.otpVerifiedAt) {
        createData.otpVerifiedAt = prefs.otpVerifiedAt.slice(0, 40);
      }

      try {
        await setDoc(userRef, createData);
      } catch (err) {
        handleFirestoreError(err, OperationType.CREATE, userPath);
      }
      return {
        role: initialRole,
        status: initialStatus,
        otpVerifiedAt: prefs?.otpVerifiedAt,
      };
    }

    const existingData = existingSnap.data();
    const resolvedRole: UserRole =
      existingData.role === 'admin' || adminUser ? 'admin' : 'user';
    const resolvedStatus: UserAccessStatus =
      existingData.status === 'blocked'
        ? 'blocked'
        : existingData.status === 'approved' || adminUser
          ? 'approved'
          : 'pending';

    const nextAutoBackup =
      prefs?.autoBackupEnabled ?? (existingData.autoBackupEnabled as boolean) ?? true;
    const nextAutoRestore =
      prefs?.autoRestoreEnabled ?? (existingData.autoRestoreEnabled as boolean) ?? true;
    const nextOtpVerifiedAt = prefs?.otpVerifiedAt
      ? prefs.otpVerifiedAt.slice(0, 40)
      : (existingData.otpVerifiedAt as string | undefined);

    const needsUpdate =
      existingData.email !== safeEmail ||
      existingData.displayName !== safeName ||
      (safePhoto && existingData.photoUrl !== safePhoto) ||
      existingData.autoBackupEnabled !== nextAutoBackup ||
      existingData.autoRestoreEnabled !== nextAutoRestore ||
      Boolean(prefs?.otpVerifiedAt && existingData.otpVerifiedAt !== prefs.otpVerifiedAt) ||
      Boolean(prefs?.markLogin);

    if (needsUpdate) {
      const updateData: Record<string, unknown> = {
        email: safeEmail,
        displayName: safeName,
        autoBackupEnabled: nextAutoBackup,
        autoRestoreEnabled: nextAutoRestore,
        updatedAt: serverTimestamp(),
      };
      if (safePhoto) updateData.photoUrl = safePhoto;
      if (nextOtpVerifiedAt) updateData.otpVerifiedAt = nextOtpVerifiedAt;
      if (prefs?.markLogin) updateData.lastLoginAt = nowIso;

      try {
        await updateDoc(userRef, updateData);
      } catch (err) {
        handleFirestoreError(err, OperationType.UPDATE, userPath);
      }
    }

    return {
      role: resolvedRole,
      status: resolvedStatus,
      otpVerifiedAt: nextOtpVerifiedAt,
    };
  })();

  inFlightProfileEnsure.set(user.uid, run);
  try {
    return await run;
  } finally {
    if (inFlightProfileEnsure.get(user.uid) === run) {
      inFlightProfileEnsure.delete(user.uid);
    }
  }
}

function toIsoString(val: unknown): string | undefined {
  if (val instanceof Timestamp) return val.toDate().toISOString();
  if (typeof val === 'string' && val.trim()) return val;
  return undefined;
}

export async function fetchUserAccessProfile(uid: string): Promise<AdminUserRecord | null> {
  const userPath = `users/${uid}`;
  try {
    const snap = await getDocFromServer(doc(db, 'users', uid));
    if (!snap.exists()) return null;
    const d = snap.data();
    const email = String(d.email || '');
    return {
      uid: String(d.uid || snap.id),
      email,
      displayName: String(d.displayName || 'User'),
      photoUrl: d.photoUrl ? String(d.photoUrl) : undefined,
      role: d.role === 'admin' || isDeveloperAdminEmail(email) ? 'admin' : 'user',
      status:
        d.status === 'blocked'
          ? 'blocked'
          : d.status === 'approved' || isDeveloperAdminEmail(email)
            ? 'approved'
            : 'pending',
      otpVerifiedAt: d.otpVerifiedAt ? String(d.otpVerifiedAt) : undefined,
      lastLoginAt: toIsoString(d.lastLoginAt),
      createdAt: toIsoString(d.createdAt),
      updatedAt: toIsoString(d.updatedAt),
    };
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, userPath);
  }
}

export async function fetchAllUsersForAdmin(): Promise<AdminUserRecord[]> {
  const user = auth.currentUser;
  if (!user || !isDeveloperAdminEmail(user.email)) {
    throw new Error('Admin access requires verified developer Gmail authentication.');
  }

  const usersPath = 'users';
  try {
    const snap = await getDocs(collection(db, 'users'));
    const list: AdminUserRecord[] = snap.docs.map((docSnap) => {
      const d = docSnap.data();
      const email = String(d.email || '');
      return {
        uid: String(d.uid || docSnap.id),
        email,
        displayName: String(d.displayName || 'User'),
        photoUrl: d.photoUrl ? String(d.photoUrl) : undefined,
        role: d.role === 'admin' || isDeveloperAdminEmail(email) ? 'admin' : 'user',
        status:
          d.status === 'blocked'
            ? 'blocked'
            : d.status === 'approved' || isDeveloperAdminEmail(email)
              ? 'approved'
              : 'pending',
        otpVerifiedAt: d.otpVerifiedAt ? String(d.otpVerifiedAt) : undefined,
        lastLoginAt: toIsoString(d.lastLoginAt),
        createdAt: toIsoString(d.createdAt),
        updatedAt: toIsoString(d.updatedAt),
      };
    });

    list.sort((a, b) => {
      const aTime = new Date(a.lastLoginAt || a.updatedAt || a.createdAt || 0).getTime();
      const bTime = new Date(b.lastLoginAt || b.updatedAt || b.createdAt || 0).getTime();
      return bTime - aTime;
    });
    return list;
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, usersPath);
  }
}

export async function updateUserAccessStatus(
  targetUid: string,
  status: UserAccessStatus,
  role?: UserRole
): Promise<void> {
  const user = auth.currentUser;
  if (!user || !isDeveloperAdminEmail(user.email)) {
    throw new Error('Only the developer admin can update user access.');
  }
  const userPath = `users/${targetUid}`;
  const updatePayload: Record<string, unknown> = {
    status,
    updatedAt: serverTimestamp(),
  };
  if (role) {
    updatePayload.role = role;
  }
  try {
    await updateDoc(doc(db, 'users', targetUid), updatePayload);
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, userPath);
  }
}

export async function syncAllMonthsToFirestore(
  uid: string,
  months: Record<string, MonthData>
): Promise<number> {
  const prevSync = inFlightSheetSync.get(uid);
  if (prevSync) {
    try {
      await prevSync;
    } catch {
      // Proceed with latest state even if prior sync errored
    }
  }

  const run = (async () => {
    const user = auth.currentUser;
    if (!user || user.uid !== uid) {
      throw new Error('Please sign in with Google before syncing to Firebase.');
    }

    const access = await ensureUserProfileDoc(user);
    if (access.status === 'blocked') {
      throw new Error('This account has been blocked from cloud sync by the administrator.');
    }

    const sheetsPath = `users/${uid}/sheets`;
    const sheetsRef = collection(db, 'users', uid, 'sheets');

    let existingIds = new Set<string>();
    try {
      const q = query(sheetsRef, where('ownerUid', '==', uid));
      const snap = await getDocs(q);
      existingIds = new Set(snap.docs.map((d) => d.id));
    } catch (err) {
      handleFirestoreError(err, OperationType.LIST, sheetsPath);
    }

    const targetIds = new Set<string>();
    let syncedCount = 0;

    for (const month of Object.values(months)) {
      const { safeId, payload } = sanitizeMonthPayload(month, uid);
      targetIds.add(safeId);
      const sheetDocPath = `${sheetsPath}/${safeId}`;
      const sheetRef = doc(db, 'users', uid, 'sheets', safeId);

      if (existingIds.has(safeId)) {
        const updateFields: Record<string, unknown> = {
          name: payload.name,
          year: payload.year,
          salaryBreakdown: payload.salaryBreakdown,
          rows: payload.rows,
          clientUpdatedAt: payload.clientUpdatedAt,
          updatedAt: serverTimestamp(),
        };
        if (payload.sheetTitle !== undefined) updateFields.sheetTitle = payload.sheetTitle;
        if (payload.sortOrder !== undefined) updateFields.sortOrder = payload.sortOrder;
        if (payload.rowOrder !== undefined) updateFields.rowOrder = payload.rowOrder;
        if (payload.columnHeaders !== undefined) {
          updateFields.columnHeaders = payload.columnHeaders;
        }
        try {
          await updateDoc(sheetRef, updateFields);
        } catch (err) {
          handleFirestoreError(err, OperationType.UPDATE, sheetDocPath);
        }
      } else {
        try {
          await setDoc(sheetRef, {
            ...payload,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        } catch (err) {
          handleFirestoreError(err, OperationType.CREATE, sheetDocPath);
        }
      }
      syncedCount++;
    }

    for (const oldId of existingIds) {
      if (!targetIds.has(oldId)) {
        const delPath = `${sheetsPath}/${oldId}`;
        try {
          await deleteDoc(doc(db, 'users', uid, 'sheets', oldId));
        } catch (err) {
          handleFirestoreError(err, OperationType.DELETE, delPath);
        }
      }
    }

    return syncedCount;
  })();

  inFlightSheetSync.set(uid, run);
  try {
    return await run;
  } finally {
    if (inFlightSheetSync.get(uid) === run) {
      inFlightSheetSync.delete(uid);
    }
  }
}

export async function fetchSheetsFromFirestore(uid: string): Promise<Record<string, MonthData>> {
  const sheetsPath = `users/${uid}/sheets`;
  const sheetsRef = collection(db, 'users', uid, 'sheets');

  try {
    const q = query(sheetsRef, where('ownerUid', '==', uid));
    const snap = await getDocs(q);
    const result: Record<string, MonthData> = {};
    snap.docs.forEach((docSnap) => {
      const data = docSnap.data();
      const monthId = String(data.id || docSnap.id);
      result[monthId] = {
        id: monthId,
        name: String(data.name || monthId),
        sheetTitle: data.sheetTitle ? String(data.sheetTitle) : undefined,
        year: typeof data.year === 'number' ? data.year : undefined,
        sortOrder: typeof data.sortOrder === 'number' ? data.sortOrder : undefined,
        rowOrder: Array.isArray(data.rowOrder) ? (data.rowOrder as string[]) : undefined,
        salaryBreakdown: data.salaryBreakdown as MonthData['salaryBreakdown'],
        rows: data.rows as MonthData['rows'],
        columnHeaders: data.columnHeaders as MonthData['columnHeaders'],
        updatedAt: String(data.clientUpdatedAt || new Date().toISOString()),
      };
    });
    return normalizeMonthsTabOrder(result, { stampMissing: false });
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, sheetsPath);
  }
}

export function subscribeToUserSheets(
  uid: string,
  onSheetsUpdate: (months: Record<string, MonthData>) => void
): Unsubscribe {
  const sheetsPath = `users/${uid}/sheets`;
  const q = query(collection(db, 'users', uid, 'sheets'), where('ownerUid', '==', uid));

  return onSnapshot(
    q,
    (snap) => {
      if (snap.metadata.hasPendingWrites) return;

      const remoteMonths: Record<string, MonthData> = {};
      snap.docs.forEach((docSnap) => {
        const data = docSnap.data();
        const monthId = String(data.id || docSnap.id);
        remoteMonths[monthId] = {
          id: monthId,
          name: String(data.name || monthId),
          sheetTitle: data.sheetTitle ? String(data.sheetTitle) : undefined,
          year: typeof data.year === 'number' ? data.year : undefined,
          sortOrder: typeof data.sortOrder === 'number' ? data.sortOrder : undefined,
          rowOrder: Array.isArray(data.rowOrder) ? (data.rowOrder as string[]) : undefined,
          salaryBreakdown: data.salaryBreakdown as MonthData['salaryBreakdown'],
          rows: data.rows as MonthData['rows'],
          columnHeaders: data.columnHeaders as MonthData['columnHeaders'],
          updatedAt: String(data.clientUpdatedAt || new Date().toISOString()),
        };
      });

      if (Object.keys(remoteMonths).length > 0) {
        onSheetsUpdate(normalizeMonthsTabOrder(remoteMonths, { stampMissing: false }));
      }
    },
    (err) => {
      handleFirestoreError(err, OperationType.LIST, sheetsPath);
    }
  );
}

export async function createFirebaseBackupSnapshot(
  uid: string,
  months: Record<string, MonthData>,
  profile: UserSecurityProfile
): Promise<{ backup: CloudBackupRecord; updatedProfile: UserSecurityProfile }> {
  const user = auth.currentUser;
  if (!user || user.uid !== uid) {
    throw new Error('Please sign in with Google before saving a Firebase backup.');
  }

  const access = await ensureUserProfileDoc(user, {
    autoBackupEnabled: profile.autoBackupEnabled ?? true,
    autoRestoreEnabled: profile.autoRestoreEnabled ?? true,
  });
  if (access.status === 'blocked') {
    throw new Error('This account has been blocked from cloud sync by the administrator.');
  }

  const backupId = `backup_${Date.now()}`;
  const backupPath = `users/${uid}/backups/${backupId}`;
  const isAndroid = typeof navigator !== 'undefined' && /Android|Mobile/i.test(navigator.userAgent);
  const deviceInfo = isAndroid ? 'Android / Mobile' : 'Chrome Web / Desktop';

  const orderedMonths = normalizeMonthsTabOrder(months, { stampMissing: true });
  const sanitizedMap: Record<string, unknown> = {};
  for (const month of Object.values(orderedMonths)) {
    const { safeId, payload } = sanitizeMonthPayload(month, uid);
    sanitizedMap[safeId] = {
      id: payload.id,
      name: payload.name,
      ...(payload.sheetTitle !== undefined ? { sheetTitle: payload.sheetTitle } : {}),
      year: payload.year,
      ...(payload.sortOrder !== undefined ? { sortOrder: payload.sortOrder } : {}),
      ...(payload.rowOrder !== undefined ? { rowOrder: payload.rowOrder } : {}),
      salaryBreakdown: payload.salaryBreakdown,
      rows: payload.rows,
      ...(payload.columnHeaders !== undefined ? { columnHeaders: payload.columnHeaders } : {}),
      updatedAt: payload.clientUpdatedAt,
    };
  }

  try {
    await setDoc(doc(db, 'users', uid, 'backups', backupId), {
      ownerUid: uid,
      id: backupId,
      deviceInfo: deviceInfo.slice(0, 120),
      monthsCount: Object.keys(orderedMonths).length,
      version: '2026.2',
      data: sanitizedMap,
      createdAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, backupPath);
  }

  const timestamp = new Date().toISOString();
  const newBackup: CloudBackupRecord = {
    id: backupId,
    timestamp,
    deviceInfo,
    monthsCount: Object.keys(orderedMonths).length,
    data: JSON.parse(JSON.stringify(orderedMonths)),
    version: '2026.2',
  };

  const existingLocal = getCloudBackups();
  const updatedLocal = [newBackup, ...existingLocal.slice(0, 9)];
  saveCloudBackups(updatedLocal);

  const updatedProfile: UserSecurityProfile = {
    ...profile,
    lastBackupTime: timestamp,
    backupCount: updatedLocal.length,
    backupSyncStatus: 'synced',
  };

  return { backup: newBackup, updatedProfile };
}

export async function fetchFirebaseBackups(uid: string): Promise<CloudBackupRecord[]> {
  const backupsPath = `users/${uid}/backups`;
  try {
    const q = query(collection(db, 'users', uid, 'backups'), where('ownerUid', '==', uid));
    const snap = await getDocs(q);
    const records: CloudBackupRecord[] = snap.docs.map((docSnap) => {
      const d = docSnap.data();
      let ts = new Date().toISOString();
      if (d.createdAt instanceof Timestamp) {
        ts = d.createdAt.toDate().toISOString();
      } else if (typeof d.createdAt === 'string') {
        ts = d.createdAt;
      }
      const rawData = (d.data || {}) as Record<string, MonthData>;
      const orderedData = normalizeMonthsTabOrder(rawData, { stampMissing: false });
      return {
        id: String(d.id || docSnap.id),
        timestamp: ts,
        deviceInfo: String(d.deviceInfo || 'Cloud Device'),
        monthsCount:
          typeof d.monthsCount === 'number'
            ? d.monthsCount
            : Object.keys(orderedData).length,
        data: orderedData,
        version: String(d.version || '2026.2'),
      };
    });

    records.sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime());
    saveCloudBackups(records.slice(0, 10));
    return records;
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, backupsPath);
  }
}

function escapeHtmlForEmail(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function buildSuggestionMailtoHref(params: {
  replyEmail: string;
  category: SuggestionCategory;
  message: string;
  appVersion?: string;
  deviceInfo?: string;
}): string {
  const safeReply = params.replyEmail.trim();
  const subject = `[PesoBudget ${params.category}] Suggestion from ${safeReply}`;
  const bodyLines = [
    `Reply-To Email: ${safeReply}`,
    `Category: ${params.category}`,
    ...(params.appVersion ? [`App Version: ${params.appVersion}`] : []),
    ...(params.deviceInfo ? [`Device: ${params.deviceInfo}`] : []),
    '',
    'Recommendation / Improvement:',
    params.message.trim(),
  ];
  return `mailto:${ADMIN_EMAIL}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(
    bodyLines.join('\n')
  )}`;
}

async function sendSuggestionViaBrowserGmailApi(
  accessToken: string,
  params: {
    senderEmail: string;
    replyEmail: string;
    category: SuggestionCategory;
    message: string;
    appVersion?: string;
    deviceInfo?: string;
  }
): Promise<boolean> {
  const cleanToken = accessToken.trim();
  if (!cleanToken || /\s/.test(cleanToken) || cleanToken.length < 20 || cleanToken.length > 4096) {
    return false;
  }

  const safeFrom = params.senderEmail.replace(/[\r\n<>]/g, '').trim() || ADMIN_EMAIL;
  const safeReply = params.replyEmail.replace(/[\r\n<>]/g, '').trim();
  const safeCategory = params.category.replace(/[\r\n<>]/g, '').trim();
  const safeVersion = escapeHtmlForEmail((params.appVersion || 'Unknown').slice(0, 32));
  const safeDevice = escapeHtmlForEmail((params.deviceInfo || 'Browser').slice(0, 120));
  const safeMsgHtml = escapeHtmlForEmail(params.message.trim()).replace(/\r?\n/g, '<br />');
  const subject = `[PesoBudget Feedback - ${safeCategory}] From ${safeReply}`;

  const htmlBody = `
    <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Arial, sans-serif; max-width: 560px; margin: 0 auto; background: #0f172a; color: #f8fafc; padding: 24px; border-radius: 14px; border: 1px solid #1e293b;">
      <div style="font-size: 12px; font-weight: 700; letter-spacing: 0.08em; text-transform: uppercase; color: #34d399; margin-bottom: 6px;">PesoBudget User Feedback</div>
      <h2 style="margin: 0 0 14px; font-size: 18px; color: #ffffff;">${escapeHtmlForEmail(safeCategory)}</h2>
      <div style="background: #020617; border: 1px solid #334155; border-radius: 10px; padding: 12px 14px; margin-bottom: 16px; font-size: 13px; color: #cbd5e1;">
        <div><strong>Reply Email:</strong> <a href="mailto:${escapeHtmlForEmail(safeReply)}" style="color: #34d399;">${escapeHtmlForEmail(safeReply)}</a></div>
        <div><strong>Google Account:</strong> ${escapeHtmlForEmail(safeFrom)}</div>
        <div><strong>App Version:</strong> ${safeVersion}</div>
        <div><strong>Device:</strong> ${safeDevice}</div>
      </div>
      <div style="background: #1e293b; border-radius: 10px; padding: 16px; font-size: 14px; line-height: 1.6; color: #f1f5f9;">
        ${safeMsgHtml}
      </div>
    </div>
  `;

  const mimeMessage = [
    `From: PesoBudget Feedback <${safeFrom}>`,
    `Reply-To: ${safeReply}`,
    `To: ${ADMIN_EMAIL}`,
    `Subject: ${subject}`,
    'MIME-Version: 1.0',
    'Content-Type: text/html; charset="UTF-8"',
    '',
    htmlBody,
  ].join('\r\n');

  const raw = encodeUtf8Base64Url(mimeMessage);
  const res = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${cleanToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ raw }),
  });

  if (res.status === 401 || res.status === 403) {
    setGoogleOAuthAccessToken(null);
  }

  return res.ok;
}

export async function submitUserSuggestion(params: {
  replyEmail: string;
  category: SuggestionCategory;
  message: string;
  appVersion?: string;
  deviceInfo?: string;
  gmailAccessTokenOverride?: string | null;
}): Promise<{
  savedToCloud: boolean;
  emailedDirectly: boolean;
  mailtoHref: string;
  suggestionId?: string;
}> {
  const cleanReplyEmail = params.replyEmail.trim().toLowerCase().slice(0, 254);
  if (!cleanReplyEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanReplyEmail)) {
    throw new Error('Please enter a valid email address so I can reply to your message.');
  }

  const cleanMessage = params.message.trim().slice(0, 2000);
  if (cleanMessage.length < 5) {
    throw new Error('Please write at least 5 characters explaining your recommendation or suggestion.');
  }

  const cleanCategory: SuggestionCategory = (
    ['Feature Idea', 'Improvement', 'UI / Design', 'Bug Report', 'Other'] as const
  ).includes(params.category)
    ? params.category
    : 'Improvement';

  const safeVersion = params.appVersion ? params.appVersion.trim().slice(0, 32) : undefined;
  const safeDevice = params.deviceInfo ? params.deviceInfo.trim().slice(0, 120) : undefined;

  const mailtoHref = buildSuggestionMailtoHref({
    replyEmail: cleanReplyEmail,
    category: cleanCategory,
    message: cleanMessage,
    appVersion: safeVersion,
    deviceInfo: safeDevice,
  });

  const user = auth.currentUser;
  const isOnline = typeof navigator === 'undefined' || navigator.onLine;
  if (!user || !isOnline) {
    return {
      savedToCloud: false,
      emailedDirectly: false,
      mailtoHref,
    };
  }

  const randomSuffix = Math.random().toString(36).slice(2, 8);
  const suggestionId = `sug_${Date.now()}_${randomSuffix}`;
  const suggestionPath = `suggestions/${suggestionId}`;
  const payload: Record<string, unknown> = {
    id: suggestionId,
    senderUid: user.uid,
    replyEmail: cleanReplyEmail,
    category: cleanCategory,
    message: cleanMessage,
    status: 'new',
    createdAt: serverTimestamp(),
  };
  if (user.email) payload.senderEmail = user.email.trim().slice(0, 254);
  if (safeVersion) payload.appVersion = safeVersion;
  if (safeDevice) payload.deviceInfo = safeDevice;

  try {
    await setDoc(doc(db, 'suggestions', suggestionId), payload);
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, suggestionPath);
  }

  let emailedDirectly = false;
  const token = params.gmailAccessTokenOverride || getGoogleOAuthAccessToken();
  if (token) {
    try {
      emailedDirectly = await sendSuggestionViaBrowserGmailApi(token, {
        senderEmail: user.email || cleanReplyEmail,
        replyEmail: cleanReplyEmail,
        category: cleanCategory,
        message: cleanMessage,
        appVersion: safeVersion,
        deviceInfo: safeDevice,
      });
    } catch (err) {
      console.warn('Could not email suggestion via Gmail API:', err);
    }
  }

  return {
    savedToCloud: true,
    emailedDirectly,
    mailtoHref,
    suggestionId,
  };
}

export async function fetchAllSuggestionsForAdmin(): Promise<UserSuggestionRecord[]> {
  const user = auth.currentUser;
  if (!user || !isDeveloperAdminEmail(user.email)) {
    throw new Error('Admin access requires verified developer Gmail authentication.');
  }

  const suggestionsPath = 'suggestions';
  try {
    const snap = await getDocs(collection(db, 'suggestions'));
    const list: UserSuggestionRecord[] = snap.docs.map((docSnap) => {
      const d = docSnap.data();
      return {
        id: String(d.id || docSnap.id),
        senderUid: String(d.senderUid || ''),
        senderEmail: d.senderEmail ? String(d.senderEmail) : undefined,
        replyEmail: String(d.replyEmail || ''),
        category: (['Feature Idea', 'Improvement', 'UI / Design', 'Bug Report', 'Other'].includes(
          String(d.category)
        )
          ? d.category
          : 'Improvement') as SuggestionCategory,
        message: String(d.message || ''),
        appVersion: d.appVersion ? String(d.appVersion) : undefined,
        deviceInfo: d.deviceInfo ? String(d.deviceInfo) : undefined,
        status: (d.status === 'reviewed' ? 'reviewed' : 'new') as SuggestionStatus,
        createdAt: toIsoString(d.createdAt),
      };
    });

    list.sort((a, b) => new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime());
    return list;
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, suggestionsPath);
  }
}

export async function updateSuggestionStatusForAdmin(
  suggestionId: string,
  status: SuggestionStatus
): Promise<void> {
  const user = auth.currentUser;
  if (!user || !isDeveloperAdminEmail(user.email)) {
    throw new Error('Only the developer admin can update suggestion status.');
  }
  const path = `suggestions/${suggestionId}`;
  try {
    await updateDoc(doc(db, 'suggestions', suggestionId), { status });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function deleteSuggestionForAdmin(suggestionId: string): Promise<void> {
  const user = auth.currentUser;
  if (!user || !isDeveloperAdminEmail(user.email)) {
    throw new Error('Only the developer admin can delete suggestions.');
  }
  const path = `suggestions/${suggestionId}`;
  try {
    await deleteDoc(doc(db, 'suggestions', suggestionId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}
