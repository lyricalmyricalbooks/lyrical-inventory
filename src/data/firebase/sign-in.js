// Who is signed in, and the extra permission to read receipts in Gmail.
import { auth, GoogleAuthProvider, googleProvider, isPublisher, onAuthStateChanged, reauthenticateWithPopup, signInWithPopup, signOut } from './sdk.js';

export const signInWithGoogle = () => signInWithPopup(auth, googleProvider);

export const signOutOfCloud = () => signOut(auth);

export const watchSignIn = (cb) => onAuthStateChanged(auth, cb);

// The signed-in user's ID token, for the Apps Script webhook (see lib/gas-auth.js).
export const getIdToken = async () => (auth.currentUser ? auth.currentUser.getIdToken() : '');

// Gmail permission is incremental, separate from normal app sign-in.
//
// `prompt: 'consent'` used to be forced here, which made Google re-run the full
// consent screen on every single connect — the reason the publisher had to
// grant Gmail access again every time they opened the finder. Google only
// prompts when a scope has not been granted yet, so dropping it turns a repeat
// connect into a popup that opens and closes on its own.
//
// Returns the expiry alongside the token so the caller can reuse a live token
// and reconnect exactly once it has actually lapsed, rather than guessing.
export const connectReceiptGmail = async () => {
  if (!isPublisher()) throw new Error('Sign in as publisher first');
  const provider = new GoogleAuthProvider();
  provider.addScope('https://www.googleapis.com/auth/gmail.readonly');
  provider.setCustomParameters({ login_hint: auth.currentUser.email });
  const result = await reauthenticateWithPopup(auth.currentUser, provider);
  const credential = GoogleAuthProvider.credentialFromResult(result);
  if (!credential?.accessToken) throw new Error('Google did not grant Gmail access');
  // Google's tokens last an hour. Expire ours a few minutes early so a scan
  // never starts on a token that dies halfway through it.
  const seconds = Number(result?._tokenResponse?.oauthExpireIn);
  const lifetime = Number.isFinite(seconds) && seconds > 0 ? seconds : 3600;
  return { token: credential.accessToken, expiresAt: Date.now() + Math.max(60, lifetime - 300) * 1000 };
};
