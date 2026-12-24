import {initializeApp} from 'firebase/app';
import {initializeAppCheck, ReCaptchaV3Provider} from 'firebase/app-check';
import {getAuth} from 'firebase/auth';
import {
  doc,
  Firestore,
  getDoc,
  getFirestore,
} from 'firebase/firestore/lite';
import firebaseConfig from '../../firebase-applet-config.json';

const app = initializeApp(firebaseConfig);

// Optional Firebase App Check (activates automatically when a reCAPTCHA v3 site key is configured)
const appCheckSiteKey = (
  import.meta.env.VITE_FIREBASE_APPCHECK_SITE_KEY?.trim() ||
  (typeof firebaseConfig.recaptchaSiteKey === 'string'
    ? firebaseConfig.recaptchaSiteKey.trim()
    : '')
);

if (typeof window !== 'undefined' && appCheckSiteKey) {
  try {
    initializeAppCheck(app, {
      provider: new ReCaptchaV3Provider(appCheckSiteKey),
      isTokenAutoRefreshEnabled: true,
    });
  } catch (err) {
    console.warn('App Check initialization skipped:', err);
  }
}

export const isAppCheckConfigured = Boolean(appCheckSiteKey);

// Use Firestore Lite (stateless HTTPS REST) because this app only performs one-shot reads/writes
// and does not use real-time onSnapshot listeners — this avoids WebChannel/long-polling timeouts.
export const db: Firestore = getFirestore(app, firebaseConfig.firestoreDatabaseId);
export const auth = getAuth(app);

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

export async function testConnection(): Promise<void> {
  try {
    await getDoc(doc(db, 'test', 'connection'));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (
      /permission-denied|invalid-argument|not-found|unauthenticated/i.test(message) &&
      !/missing or insufficient/i.test(message)
    ) {
      console.error('Please check your Firebase configuration.');
      return;
    }
    if (/does not exist|database/i.test(message)) {
      console.error('Please check your Firebase configuration.');
      return;
    }
    console.warn(
      'Sin conexión directa temporal con Cloud Firestore; la app seguirá funcionando con la caché diaria HTML.'
    );
  }
}

void testConnection();
