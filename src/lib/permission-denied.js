// Did the database refuse this because of who is signed in?
// The two backends report a rules rejection differently: Firestore sets
// code:'permission-denied' and a message of "Missing or insufficient
// permissions", while the Realtime Database puts PERMISSION_DENIED in the
// message text. The submission handlers only checked the RTDB spelling, so a
// Firestore book's rejection fell through to the generic failure message.

export function isPermissionDenied(err) {
  if (!err) return false;
  if (err.code === 'permission-denied' || err.code === 'PERMISSION_DENIED') return true;
  return typeof err.message === 'string' && err.message.includes('PERMISSION_DENIED');
}
