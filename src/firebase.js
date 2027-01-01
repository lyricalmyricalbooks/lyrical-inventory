// Connects the app to Firebase. Loaded before any screen; what it can do is in src/data/firebase/, one file for each job.
import { cloud, connectCloud } from './data/cloud.js';
import { firebaseCloud } from './data/firebase/index.js';
import { isTestProfileActive, installSandboxBackend } from './lib/test-profile.js';

connectCloud(firebaseCloud);

// The Test Profile never reads or writes the real cloud: everything above (sign-in aside) is swapped for a copy kept on
// this device. Last, so it covers anything added later too.
if (isTestProfileActive()) installSandboxBackend(cloud, window.localStorage);

cloud.ready = true;
document.dispatchEvent(new Event('firebase-ready'));
