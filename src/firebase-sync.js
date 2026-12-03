import { initializeApp } from 'https://www.gstatic.com/firebasejs/13.4.0/firebase-app.js';
import { getAnalytics } from 'https://www.gstatic.com/firebasejs/13.4.0/firebase-analytics.js';
import {
  collection,
  deleteDoc,
  doc,
  getFirestore,
  onSnapshot,
  setDoc,
  writeBatch,
} from 'https://www.gstatic.com/firebasejs/13.4.0/firebase-firestore.js';

const firebaseConfig = {
  apiKey: 'AIzaSyC7u_hiZW0ZnX_b1yqGjKYZNep-riOxppI',
  authDomain: 'metoronome.firebaseapp.com',
  projectId: 'metoronome',
  storageBucket: 'metoronome.firebasestorage.app',
  messagingSenderId: '751877350525',
  appId: '1:751877350525:web:8ce93fb97cc9047aeffd14',
  measurementId: 'G-ZXSRYCNBTX',
};

const SONGS_COLLECTION = 'songs';

let db = null;
let unsubscribe = null;
let seededChecked = false;
let currentHandlers = null;

function setStatus(state, message) {
  if (currentHandlers && typeof currentHandlers.onStatus === 'function') {
    currentHandlers.onStatus(state, message);
  }
}

function toFirestoreSongPayload(song, existingCreatedAt) {
  return {
    id: song.id,
    title: song.title,
    countIn: song.countIn,
    endMeasure: song.endMeasure,
    events: song.events,
    createdAt: existingCreatedAt || song.createdAt || Date.now(),
    updatedAt: Date.now(),
  };
}

function formatFirestoreError(err) {
  const code = err && err.code ? String(err.code) : '';
  if (code === 'permission-denied') {
    return 'Firestoreの権限エラーです（ルール設定を確認してください）';
  }
  if (code === 'unavailable') {
    return 'オフラインのためローカルデータを使用中';
  }
  return 'クラウド同期エラー（ローカル保存は継続）';
}

function startListening(handlers) {
  currentHandlers = handlers;
  if (!db) {
    try {
      const app = initializeApp(firebaseConfig);
      try {
        getAnalytics(app);
      } catch (_) {
        // Ignore analytics errors (e.g. blocked trackers)
      }
      db = getFirestore(app);
    } catch (err) {
      setStatus('error', formatFirestoreError(err));
      return;
    }
  }

  if (unsubscribe) {
    unsubscribe();
    unsubscribe = null;
  }

  setStatus('connecting', 'クラウド接続中...');
  const colRef = collection(db, SONGS_COLLECTION);

  unsubscribe = onSnapshot(
    colRef,
    async (snapshot) => {
      const docs = [];
      snapshot.forEach((docSnap) => {
        const data = docSnap.data();
        if (data && typeof data === 'object') {
          docs.push({
            id: data.id || docSnap.id,
            title: data.title,
            countIn: data.countIn,
            endMeasure: data.endMeasure,
            events: data.events,
            createdAt: data.createdAt || 0,
            updatedAt: data.updatedAt || 0,
          });
        }
      });

      if (snapshot.empty && !snapshot.metadata.fromCache && !seededChecked) {
        seededChecked = true;
        const seedSongs =
          typeof handlers.getSeedSongs === 'function' ? handlers.getSeedSongs() : [];
        if (seedSongs.length > 0) {
          try {
            await saveMany(seedSongs);
            setStatus('synced', 'クラウド共有中（初期曲を登録しました）');
          } catch (err) {
            setStatus('error', formatFirestoreError(err));
          }
          return;
        }
      }

      if (!snapshot.metadata.fromCache) {
        seededChecked = true;
      }

      docs.sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
      if (typeof handlers.onSongs === 'function') {
        handlers.onSongs(docs);
      }

      if (snapshot.metadata.fromCache) {
        setStatus('offline', 'オフラインキャッシュ表示中');
      } else {
        setStatus('synced', `クラウド共有中（${docs.length}曲）`);
      }
    },
    (err) => {
      setStatus('error', formatFirestoreError(err));
    }
  );
}

async function saveSong(song) {
  if (!db) return;
  try {
    const ref = doc(db, SONGS_COLLECTION, song.id);
    await setDoc(ref, toFirestoreSongPayload(song), { merge: true });
    setStatus('synced', 'クラウドに保存しました');
  } catch (err) {
    setStatus('error', formatFirestoreError(err));
    throw err;
  }
}

async function saveMany(songs) {
  if (!db || !Array.isArray(songs) || songs.length === 0) return;
  try {
    const batch = writeBatch(db);
    const baseTime = Date.now();
    songs.forEach((song, idx) => {
      const ref = doc(db, SONGS_COLLECTION, song.id);
      const createdAt = song.createdAt || baseTime + idx;
      batch.set(ref, toFirestoreSongPayload(song, createdAt), { merge: true });
    });
    await batch.commit();
    setStatus('synced', `クラウドに保存しました（${songs.length}曲）`);
  } catch (err) {
    setStatus('error', formatFirestoreError(err));
    throw err;
  }
}

async function deleteSong(songId) {
  if (!db || !songId) return;
  try {
    await deleteDoc(doc(db, SONGS_COLLECTION, songId));
    setStatus('synced', 'クラウドから削除しました');
  } catch (err) {
    setStatus('error', formatFirestoreError(err));
    throw err;
  }
}

const syncApi = {
  isSupported: true,
  startListening,
  saveSong,
  saveMany,
  deleteSong,
};

window.MetoroCloudSync = syncApi;

if (window.MetoroAppCloudBridge && typeof window.MetoroAppCloudBridge.onReady === 'function') {
  window.MetoroAppCloudBridge.onReady(syncApi);
}
