const {
  useState,
  useEffect,
  useRef,
  useMemo,
  useCallback
} = React;

/* ════════════════════════════════════════════════════════════════
 * 0. 공통 유틸 / 저장소
 * ════════════════════════════════════════════════════════════════ */
const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
const rid = (n = 8) => {
  const ch = 'abcdefghijklmnopqrstuvwxyz0123456789';
  let s = '';
  try {
    const a = new Uint8Array(n);
    crypto.getRandomValues(a);
    for (const x of a) s += ch[x % 36];
    return s;
  } catch (e) {
    for (let i = 0; i < n; i++) s += ch[Math.random() * 36 | 0];
    return s;
  }
};
const now = () => Date.now();
const f1 = n => (Math.round(n * 10) / 10).toString();
const remap = (v, lo, hi) => clamp(((v || 0) - lo) / (hi - lo));
const fmtClock = ts => {
  try {
    const d = new Date(ts);
    return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
  } catch (e) {
    return '';
  }
};
const fmtDate = ts => {
  try {
    return new Date(ts).toLocaleDateString('ko-KR', {
      month: 'long',
      day: 'numeric'
    });
  } catch (e) {
    return '';
  }
};
function safeStore(kind) {
  const s = () => {
    try {
      return window[kind];
    } catch (e) {
      return null;
    }
  };
  return {
    get(k, d = null) {
      try {
        const st = s();
        const v = st && st.getItem(k);
        return v == null ? d : JSON.parse(v);
      } catch (e) {
        return d;
      }
    },
    set(k, v) {
      try {
        const st = s();
        if (!st) return false;
        st.setItem(k, JSON.stringify(v));
        return true;
      } catch (e) {
        return false;
      }
    },
    del(k) {
      try {
        const st = s();
        st && st.removeItem(k);
      } catch (e) {}
    }
  };
}
const store = safeStore('localStorage');
const sstore = safeStore('sessionStorage');
const KEYS = {
  // ── 가상 서버 (실서비스에선 백엔드) ──
  accounts: 'lf.v2.srv.accounts',
  rooms: 'lf.v2.srv.rooms',
  requests: 'lf.v2.srv.requests',
  friends: 'lf.v2.srv.friends',
  // ── 기기(클라이언트) 상태 ──
  acct: id => 'lf.v2.acct.' + id,
  // 계정별: 친구 목록, 내 방(비밀번호 사본), 마지막 연결
  mine: 'lf.v2.mine',
  // 이 기기에서 써 본 계정 아이디
  guests: 'lf.v2.guests',
  // 계정 없이 링크로 들어간 방의 입장권
  last: 'lf.v2.last',
  // 이 기기에서 마지막으로 쓴 신원 (앱 재실행 시 이어가기)
  prefs: 'lf.v2.prefs',
  bus: 'lf.v2.bus',
  // ── 탭(sessionStorage) ──
  session: 'lf.v2.session',
  client: 'lf.v2.client',
  ice: 'lf.v2.ice',
  v1pair: 'lf.v1.pair'
};
const HAS_BC = typeof BroadcastChannel === 'function';
const IOS = (() => {
  try {
    return /iP(hone|ad|od)/.test(navigator.userAgent) || navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1;
  } catch (e) {
    return false;
  }
})();
let CLIENT = (() => {
  let c = sstore.get(KEYS.client);
  if (!c) {
    c = rid(12);
    sstore.set(KEYS.client, c);
  }
  return c;
})();
function isFeatureAllowed(feature) {
  try {
    const p = document.permissionsPolicy || document.featurePolicy;
    if (p && typeof p.allowsFeature === 'function') return p.allowsFeature(feature);
  } catch (e) {}
  return true;
}
const tagErr = code => Object.assign(new Error(code), {
  code
});
const withTimeout = (p, ms, code) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(tagErr(code)), ms))]);
const ID_RE = /^[0-9A-Za-z가-힣ㄱ-ㅎ_.\-]{2,16}$/;
const idProblem = v => !v ? '아이디를 입력해 주세요' : ID_RE.test(v) ? '' : '2–16자, 한글·영문·숫자·_ - . 만 쓸 수 있어요';
function hash53(str, seed = 7) {
  let h1 = 0xdeadbeef ^ seed,
    h2 = 0x41c6ce57 ^ seed;
  for (let i = 0; i < str.length; i++) {
    const c = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 = Math.imul(h1 ^ h1 >>> 16, 2246822507) ^ Math.imul(h2 ^ h2 >>> 13, 3266489909);
  h2 = Math.imul(h2 ^ h2 >>> 16, 2246822507) ^ Math.imul(h1 ^ h1 >>> 13, 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}
const CODE_CH = 'abcdefghjkmnpqrstuvwxyz23456789';
const roomCode = () => {
  const r = rid(12);
  let s = '';
  for (let i = 0; i < 6; i++) s += CODE_CH[r.charCodeAt(i) * 7 % CODE_CH.length];
  return s;
};

/* ── 아이폰 주소창이 화면 위를 덮는 만큼 내려 두기 ──
 * viewport-fit=cover 로 그리는 아이폰 사파리·인앱 브라우저(카톡 등)는 상태바(노치)뿐 아니라
 * 주소창도 화면 맨 위를 덮습니다. env(safe-area-inset-top) 은 상태바만 알려 주므로,
 * 앱 전체가 주소창 아래에서 시작하도록 모자란 만큼을 --browserTop 으로 더합니다.
 * (홈 화면에 추가한 앱(standalone)·안드로이드는 주소창이 화면 밖이라 0) */
const STANDALONE = (() => {
  try {
    return window.matchMedia && window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  } catch (e) {
    return false;
  }
})();
function applyBrowserInset() {
  try {
    const root = document.documentElement;
    if (!IOS || STANDALONE) {
      root.style.setProperty('--browserTop', '0px');
      return;
    }
    let inset = 0;
    const p = document.createElement('div');
    p.style.cssText = 'position:fixed;top:0;left:0;width:0;height:0;padding-top:env(safe-area-inset-top,0px);pointer-events:none';
    (document.body || root).appendChild(p);
    try {
      inset = parseFloat(getComputedStyle(p).paddingTop) || 0;
    } catch (e) {}
    p.remove();
    // 상태바(inset) + 주소창(약 50) 을 합쳐 최소 96 — 그 아래부터 앱이 시작합니다
    root.style.setProperty('--browserTop', Math.max(0, Math.round(96 - inset)) + 'px');
  } catch (e) {}
}
if (typeof document !== 'undefined') {
  if (document.body) applyBrowserInset();else document.addEventListener('DOMContentLoaded', applyBrowserInset);
  window.addEventListener('orientationchange', () => setTimeout(applyBrowserInset, 120));
  window.addEventListener('resize', applyBrowserInset, {
    passive: true
  });
}

/* 초대 링크: 아티팩트 안에서는 claude.ai 주소 + #join-코드, 직접 호스팅하면 현재 주소 기준.
 * ▶ 앱 출시 시: https://내도메인/j/{code} 같은 유니버설 링크로 바꾸면 됨 */
const ARTIFACT_URL = 'https://claude.ai/artifact/2aJB18JM23vu6ZbNvmCTE6';
function inviteBase() {
  try {
    if (window.top !== window) {
      const anc = location.ancestorOrigins ? Array.from(location.ancestorOrigins) : [];
      if (anc.some(o => /(^|\.)claude\.ai$/.test(new URL(o).hostname)) || /claude\.ai/.test(document.referrer)) return ARTIFACT_URL;
    }
  } catch (e) {}
  return location.href.split('#')[0];
}
// 초대 링크: 방 정보를 함께 실어 두면 서버 없이도 링크를 받은 기기가 방을 확인할 수 있습니다 (테스트 빌드)
const inviteUrl = code => `${inviteBase()}#join-${code}${typeof roomPack === 'function' ? roomPack(code) : ''}`;
const shareText = (code, pw) => `이 링크로 들어와: ${inviteUrl(code)} / 비밀번호: ${pw}`;
const parseJoin = s => {
  const m = String(s || '').match(/#?join-([a-z0-9]{4,12})\b/i);
  return m ? m[1].toLowerCase() : null;
};
async function copyText(text) {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch (e) {}
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.cssText = 'position:fixed;left:0;top:0;opacity:0;';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand && document.execCommand('copy');
    ta.remove();
    return !!ok;
  } catch (e) {
    return false;
  }
}

/* ════════════════════════════════════════════════════════════════
 * 1. 표정 모델 — 모든 값 0..1 (tilt는 도, look은 -1..1)
 * ════════════════════════════════════════════════════════════════ */
// 표정 채널 순서 = 전송 배열 순서. 새 채널은 **맨 뒤에만** 붙입니다(구버전 앱과 주고받아도 앞자리가 밀리지 않게).
// winkL/winkR: 보내는 쪽이 '윙크로 확정'한 신호(0/1). 받는 쪽은 눈 값 차이를 다시 추측하지 않고 이 값을 그대로 씁니다.
//  (구버전 앱은 뒤 두 칸을 무시하고 blinkL/R 만 보므로 예전처럼 동작)
const NEUTRAL = {
  blinkL: 0,
  blinkR: 0,
  smile: 0,
  squint: 0,
  jaw: 0,
  frown: 0,
  browUp: 0,
  tilt: 0,
  lookX: 0,
  lookY: 0,
  tongue: 0,
  winkL: 0,
  winkR: 0
};
const EXPR_KEYS = Object.keys(NEUTRAL);
const SLEEP = {
  ...NEUTRAL,
  blinkL: 1,
  blinkR: 1,
  smile: .18,
  tilt: 5,
  lookY: .3
};
const AWAY_FACE = {
  ...NEUTRAL,
  blinkL: .95,
  blinkR: .95,
  lookY: .26,
  smile: .12,
  tilt: 4
}; // 자리 비움: 눈 감은 잠깐 자는 얼굴
const CAM_NOFACE = {
  ...NEUTRAL,
  blinkL: .4,
  blinkR: .4,
  lookY: .6
};
const packExpr = e => EXPR_KEYS.map(k => Math.round((e[k] || 0) * 100) / 100);
const unpackExpr = a => {
  const e = {};
  EXPR_KEYS.forEach((k, i) => {
    const v = Array.isArray(a) ? +a[i] : 0;
    e[k] = Number.isFinite(v) ? v : 0;
  });
  e.tilt = clamp(e.tilt, -35, 35);
  e.lookX = clamp(e.lookX, -1, 1);
  e.lookY = clamp(e.lookY, -1, 1);
  return e;
};

/* ════════════════════════════════════════════════════════════════
 * 2. 서버 Srv — 계정 / 방(비밀번호·입장권) / 친구 요청 / 친구 관계
 *    · 계정·방·친구는 /api/social(Vercel Blob)에 있고, 기기마다 같은 값을 봅니다.
 *    · 화면이 읽을 때는 이 기기에 받아 둔 사본을 바로 돌려주고,
 *      바뀌는 일(만들기·신청·수락·입장)만 서버에 다녀와 반영합니다.
 *    · 실시간 표정·음성은 여기가 아니라 WebRTC(PeerTransport)가 나릅니다.
 * ════════════════════════════════════════════════════════════════ */
/* ════════════════════════════════════════════════════════════════
 * 2-1. 테스트 빌드용 로컬 서버 — 서버 함수가 없는 정적 호스팅(GitHub Pages)에서
 *      /api/social 을 대신합니다. 계정·방·친구·입장권을 이 브라우저의
 *      localStorage에 두고, 초대 링크에는 방 정보(방장·비밀번호·힌트)를 함께 실어
 *      링크를 받은 다른 기기도 서버 없이 비밀번호를 확인하고 들어올 수 있게 했습니다.
 * ════════════════════════════════════════════════════════════════ */
const LAPI_DB = 'lf.test.srv.v1';
const lapiRead = () => {
  try {
    return JSON.parse(localStorage.getItem(LAPI_DB)) || {};
  } catch (e) {
    return {};
  }
};
const lapiWrite = d => {
  try {
    localStorage.setItem(LAPI_DB, JSON.stringify(d));
  } catch (e) {}
};
const b64e = s => {
  try {
    return btoa(unescape(encodeURIComponent(s))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  } catch (e) {
    return '';
  }
};
const b64d = s => {
  try {
    return decodeURIComponent(escape(atob(String(s).replace(/-/g, '+').replace(/_/g, '/'))));
  } catch (e) {
    return '';
  }
};

/* 초대 링크에 실리는 방 정보 — 링크를 받은 기기가 서버 없이 방을 확인할 수 있게 */
function roomPack(code) {
  const d = lapiRead();
  const r = d.rooms && d.rooms[code];
  if (!r) return '';
  const s = b64e(JSON.stringify({
    h: r.host,
    p: r.password,
    n: r.hint || ''
  }));
  return s ? '~' + s : '';
}
function roomFromHash(code) {
  let h = '';
  try {
    h = decodeURIComponent(location.hash || '');
  } catch (e) {
    h = location.hash || '';
  }
  const m = h.match(new RegExp('#join-' + code + '~([A-Za-z0-9_-]+)', 'i'));
  if (!m) return null;
  let j = null;
  try {
    j = JSON.parse(b64d(m[1]));
  } catch (e) {
    j = null;
  }
  if (!j || !j.h) return null;
  return {
    code,
    host: String(j.h),
    password: String(j.p || ''),
    hint: String(j.n || ''),
    createdAt: 0,
    at: 0,
    guests: [],
    remote: true
  };
}

function LocalApi(action, body) {
  const d = lapiRead();
  d.accounts = d.accounts || {};
  d.rooms = d.rooms || {};
  d.friends = d.friends || {};
  d.requests = d.requests || [];
  d.passes = d.passes || {};
  d.tries = d.tries || {};
  const ok = o => Object.assign({
    ok: true
  }, o || {});
  const no = (reason, extra) => Object.assign({
    ok: false,
    reason
  }, extra || {});
  const seed = code => {
    if (!d.rooms[code]) {
      const r = roomFromHash(code);
      if (r) {
        d.rooms[code] = r;
        lapiWrite(d);
      }
    }
    return d.rooms[code] || null;
  };
  const save = () => lapiWrite(d);
  switch (action) {
    case 'rtc.ice':
      return ok({
        iceServers: []
      });
    case 'accounts.list':
      return ok({
        accounts: Object.values(d.accounts)
      });
    case 'account.create':
      {
        const id = String(body.id || '');
        if (!ID_RE.test(id)) return no('bad-name');
        if (d.accounts[id]) return no('taken');
        d.accounts[id] = {
          id,
          createdAt: now()
        };
        save();
        return ok({
          account: d.accounts[id],
          accounts: Object.values(d.accounts)
        });
      }
    case 'friends.sync':
      {
        const id = String(body.id || '');
        const mine = Object.values(d.rooms).find(r => r && r.host === id) || null;
        return ok({
          accounts: Object.values(d.accounts),
          friends: d.friends,
          requests: d.requests,
          myRoom: mine,
          ring: d.ring || null
        });
      }
    case 'friend.ring':
      {
        d.ring = {
          from: String(body.from || ''),
          to: String(body.to || ''),
          ts: now()
        };
        save();
        return ok({
          ring: d.ring
        });
      }
    case 'friend.request':
      {
        const from = String(body.from || ''),
          to = String(body.to || '');
        if (!from || !to || from === to) return no('bad');
        if (!d.accounts[to]) return no('no-account');
        const key = [from, to].sort().join('~');
        if (d.friends[key]) return ok({
          status: 'friends'
        });
        const q = d.requests.find(x => x && x.from === from && x.to === to && x.status === 'pending');
        if (q) return ok({
          status: 'pending',
          request: q
        });
        const req = {
          id: rid(10),
          from,
          to,
          status: 'pending',
          ts: now()
        };
        d.requests.push(req);
        save();
        return ok({
          status: 'pending',
          request: req
        });
      }
    case 'friend.respond':
      {
        const q = d.requests.find(x => x && x.id === body.id);
        if (!q) return no('missing');
        q.status = body.accept ? 'accepted' : 'declined';
        if (body.accept) d.friends[[q.from, q.to].sort().join('~')] = {
          since: now()
        };
        save();
        return ok({
          status: q.status
        });
      }
    case 'friend.cancel':
      {
        const q = d.requests.find(x => x && x.id === body.id);
        if (q) q.status = 'canceled';
        save();
        return ok({
          status: 'canceled'
        });
      }
    case 'friend.unfriend':
      {
        delete d.friends[[String(body.a || ''), String(body.b || '')].sort().join('~')];
        save();
        return ok({});
      }
    case 'room.create':
      {
        const code = String(body.code || '').toLowerCase();
        if (!code) return no('bad');
        if (d.rooms[code]) return no('code-taken');
        const r = {
          code,
          host: String(body.host || ''),
          password: String(body.password || ''),
          hint: String(body.hint || ''),
          createdAt: now(),
          at: now(),
          guests: []
        };
        d.rooms[code] = r;
        save();
        return ok({
          room: r
        });
      }
    case 'room.get':
      {
        const r = seed(String(body.code || ''));
        if (!r) return no('missing');
        return ok({
          room: r
        });
      }
    case 'room.try':
      {
        const code = String(body.code || '');
        const r = seed(code);
        if (!r) return no('missing');
        const T = d.tries[code] = d.tries[code] || {};
        const ck = String(body.client || 'x');
        const st = T[ck] = T[ck] || {
          n: 0,
          at: 0
        };
        if (st.n >= 5 && now() - st.at < 60000) {
          save();
          return no('locked', {
            until: st.at + 60000
          });
        }
        if (String(body.password || '') !== String(r.password || '')) {
          st.n += 1;
          st.at = now();
          save();
          return no('wrong', {
            left: Math.max(0, 5 - st.n)
          });
        }
        st.n = 0;
        const pass = rid(18);
        d.passes[code] = d.passes[code] || {};
        d.passes[code][pass] = {
          at: now(),
          client: ck
        };
        save();
        return ok({
          pass,
          room: r
        });
      }
    case 'room.claim':
      {
        const code = String(body.code || '');
        const r = seed(code);
        if (!r) return no('missing');
        const P = d.passes[code] || {};
        if (!body.pass || !P[body.pass]) return no('expired');
        const id = String(body.guestId || '').trim();
        if (!ID_RE.test(id)) return no('bad-name');
        if (id === r.host) return no('same');
        const gs = r.guests = Array.isArray(r.guests) ? r.guests : [];
        const same = gs.find(g => g && g.id === id);
        if (same && !body.takeover && same.client && same.client !== String(body.client || '')) {
          return no('name-taken', {
            guestId: same.id,
            canTakeover: true
          });
        }
        let seat = same ? same.seat : [0, 1, 2].find(s => !gs.some(g => g && g.seat === s));
        if (seat == null) return no('full', {
          atCapacity: true
        });
        const ticket = same && same.ticket || rid(20);
        const g = {
          id,
          ticket,
          seat,
          client: String(body.client || ''),
          at: now(),
          isAccount: !!body.isAccount
        };
        r.guests = gs.filter(x => !x || x.id !== id).concat([g]);
        r.at = now();
        delete P[body.pass];
        save();
        return ok({
          ticket,
          seat,
          room: r
        });
      }
    case 'room.heartbeat':
      {
        const code = String(body.code || '');
        const r = d.rooms[code];
        if (!r) return no('missing');
        r.at = now();
        save();
        return ok({
          room: r
        });
      }
    case 'room.guestbeat':
      {
        const code = String(body.code || '');
        const r = seed(code);
        if (!r) return no('missing');
        const g = (r.guests || []).find(x => x && x.ticket === body.ticket);
        if (g) g.at = now();
        r.at = now();
        save();
        return ok({
          room: r
        });
      }
    case 'room.leave':
      {
        const code = String(body.code || '');
        const r = d.rooms[code];
        if (!r) return no('missing');
        r.guests = (r.guests || []).filter(x => !x || x.ticket !== body.ticket);
        r.at = now();
        save();
        return ok({});
      }
    case 'room.rename':
      {
        const code = String(body.code || '');
        const r = d.rooms[code];
        if (!r) return no('missing');
        const g = (r.guests || []).find(x => x && x.ticket === body.ticket);
        if (!g) return no('missing');
        g.id = String(body.newId || g.id);
        g.isAccount = !!body.isAccount;
        r.at = now();
        save();
        return ok({
          id: g.id,
          room: r
        });
      }
    case 'room.update':
      {
        const code = String(body.code || '');
        const r = d.rooms[code];
        if (!r) return no('missing');
        if ('password' in body) r.password = String(body.password || '');
        if ('hint' in body) r.hint = String(body.hint || '');
        r.at = now();
        save();
        return ok({
          room: r
        });
      }
    case 'room.delete':
      {
        const code = String(body.code || '');
        if (!d.rooms[code]) return no('missing');
        delete d.rooms[code];
        save();
        return ok({});
      }
    case 'room.kick':
      {
        const code = String(body.code || '');
        const r = d.rooms[code];
        if (!r) return no('missing');
        const who = body.guestId ? [String(body.guestId)] : [];
        r.guests = (r.guests || []).filter(x => !x || (who.length ? !who.includes(x.id) : false));
        r.at = now();
        save();
        return ok({
          room: r
        });
      }
    default:
      return ok({});
  }
}

const Srv = (() => {
  const subs = new Set();
  const S = {
    accounts: {},
    friends: {},
    requests: [],
    rooms: {},
    gone: {},
    ready: false,
    me: null,
    offline: false,
    at: 0,
    ring: null,
    myRoom: null
  };
  const emit = () => subs.forEach(f => {
    try {
      f();
    } catch (e) {}
  });
  const pk = (a, b) => [a, b].sort().join('~');
  async function api(action, body = {}, opts = {}) {
    try {
      let d = null;
      if (window.__LF_LOCAL_API) {
        // 테스트 빌드(GitHub Pages처럼 서버 함수가 없는 곳): 브라우저 안 로컬 서버가 답합니다
        d = await LocalApi(action, {
          client: CLIENT,
          ...body
        });
      } else {
        const r = await fetch('/api/social', {
          method: 'POST',
          cache: 'no-store',
          keepalive: !!opts.keepalive,
          headers: {
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({
            action,
            client: CLIENT,
            ...body
          })
        });
        d = await r.json().catch(() => null);
      }
      if (!d || typeof d !== 'object') {
        S.offline = false;
        return {
          ok: false,
          reason: 'bad'
        };
      }
      S.offline = false;
      if (d.room) {
        S.rooms[d.room.code] = d.room;
        delete S.gone[d.room.code];
      }
      // friends.sync는 아이디 문자열 배열, accounts.list는 객체 배열로 답함 → 둘 다 받기 (문자열을 버리면 재실행 때 계정이 없는 걸로 보임)
      if (Array.isArray(d.accounts)) {
        const prev = S.accounts;
        S.accounts = {};
        d.accounts.forEach(a => {
          const id = typeof a === 'string' ? a : a && a.id;
          if (id) S.accounts[id] = typeof a === 'string' ? prev[id] || {
            id
          } : a;
        });
      }
      if (d.friends && typeof d.friends === 'object') S.friends = d.friends;
      if (Array.isArray(d.requests)) S.requests = d.requests;
      if ('ring' in d) S.ring = d.ring;
      emit();
      return d;
    } catch (e) {
      S.offline = true;
      emit();
      return {
        ok: false,
        reason: 'offline'
      };
    }
  }
  const S_ = {
    MAX_TRIES: 5,
    subscribe(f) {
      subs.add(f);
      return () => subs.delete(f);
    },
    touch: emit,
    pairKey: pk,
    ready() {
      return S.ready;
    },
    offline() {
      return S.offline;
    },
    at() {
      return S.at;
    },
    me() {
      return S.me;
    },
    /* ── 읽기: 받아 둔 사본 ── */
    accounts() {
      return Object.values(S.accounts).sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
    },
    exists(id) {
      return !!S.accounts[id];
    },
    account(id) {
      return S.accounts[id] || null;
    },
    room(code) {
      return code && S.rooms[code] || null;
    },
    isGone(code) {
      return !!S.gone[code];
    },
    goneWhy(code) {
      return S.gone[code] || null;
    },
    // 'deleted' = 내가 없앰, 'closed'/true = 서버에서 사라짐
    myRoomInfo() {
      return S.myRoom;
    },
    // { id, room|null, sentAt } — friends.sync가 알려 준 '내 방'
    rooms() {
      return Object.values(S.rooms);
    },
    myRoom(id) {
      return Object.values(S.rooms).find(r => r && r.host === id) || null;
    },
    requests() {
      return S.requests;
    },
    between(a, b) {
      return S.requests.filter(q => q.from === a && q.to === b || q.from === b && q.to === a).sort((x, y) => y.ts - x.ts)[0] || null;
    },
    incoming(id) {
      return S.requests.filter(q => q.to === id && q.status === 'pending');
    },
    friendships() {
      return S.friends;
    },
    areFriends(a, b) {
      return !!(a && b && S.friends[pk(a, b)]);
    },
    friendSince(a, b) {
      const f = S.friends[pk(a, b)];
      return f ? f.since : null;
    },
    friendState(a, b) {
      if (S.friends[pk(a, b)]) return 'friends';
      return S.ready ? 'not' : 'unknown';
    },
    ticketState(code, ticket) {
      const r = S.rooms[code];
      if (!r) return S.gone[code] ? 'gone' : 'unknown';
      const gs = Array.isArray(r.guests) ? r.guests : r.guest ? [r.guest] : [];
      return ticket && gs.some(g => g && g.ticket === ticket) ? 'ok' : 'no';
    },
    validTicket(code, ticket) {
      return S_.ticketState(code, ticket) === 'ok';
    },
    movedFrom(code, ticket) {
      const r = S.rooms[code];
      return !!(r && ticket && r.moved && r.moved.ticket === ticket);
    },
    // 다른 기기가 이 입장권 자리를 이어받음

    /* ── 쓰기: 서버에 다녀옴 ── */
    async start(id) {
      S.me = id || null;
      if (!S.me) {
        S.ready = true;
        emit();
        return {
          ok: true
        };
      }
      return S_.syncFriends(S.me);
    },
    async syncFriends(id) {
      const who = id || S.me;
      if (!who) return {
        ok: false,
        reason: 'no-id'
      };
      S.me = who;
      const sentAt = now();
      const r = await api('friends.sync', {
        id: who
      });
      if (r.ok) {
        S.ready = true;
        S.at = now();
        // 서버가 '내 방'을 답했을 때만 기록 ('myRoom' 키가 없으면 구버전 서버 → 판단 보류)
        if ('myRoom' in r && (!S.myRoom || S.myRoom.id !== who || sentAt >= S.myRoom.sentAt)) {
          S.myRoom = {
            id: who,
            room: r.myRoom || null,
            sentAt
          };
          // 서버는 방장당 방을 하나만 둠 → 받아 둔 사본에서 이 방장의 다른(닫힌) 방은 지움
          Object.keys(S.rooms).forEach(c => {
            const x = S.rooms[c];
            if (x && x.host === who && !(r.myRoom && r.myRoom.code === c)) delete S.rooms[c];
          });
          if (r.myRoom && r.myRoom.code) {
            S.rooms[r.myRoom.code] = r.myRoom;
            delete S.gone[r.myRoom.code];
          }
        }
        emit();
      }
      return r;
    },
    refresh() {
      return S.me ? S_.syncFriends(S.me) : Promise.resolve({
        ok: false
      });
    },
    async peekAccounts() {
      const r = await api('accounts.list', {});
      if (r.ok) {
        S.accounts = {};
        (r.accounts || []).forEach(a => {
          if (a && a.id) S.accounts[a.id] = a;
        });
        emit();
      }
      return r;
    },
    async register(id) {
      const r = await api('account.create', {
        id
      });
      if (r.ok) {
        S.accounts[id] = {
          id,
          createdAt: now()
        };
        emit();
      }
      return r;
    },
    async createRoom(host, password, hint) {
      for (let i = 0; i < 4; i++) {
        const code = roomCode();
        const r = await api('room.create', {
          code,
          host,
          password,
          hint
        });
        if (r.ok) return {
          ok: true,
          code: r.room && r.room.code || code,
          room: r.room
        };
        if (r.reason !== 'code-taken') return r;
      }
      return {
        ok: false,
        reason: 'retry'
      };
    },
    async updateRoom(code, host, patch) {
      return api('room.update', {
        code,
        host,
        ...patch
      });
    },
    async deleteRoom(code, host) {
      const r = await api('room.delete', {
        code,
        host
      });
      if (r.ok || r.reason === 'missing') {
        delete S.rooms[code];
        S.gone[code] = 'deleted';
        emit();
      }
      return r;
    },
    async kick(code, host, opts) {
      return api('room.kick', {
        code,
        host,
        ...(opts || {})
      });
    },
    /* ── 방장 하트비트: 서버가 '없는 방'이라 하면(만료·삭제) 닫힌 방으로 표시 ── */
    async heartbeat(code, host, force, keepalive) {
      if (!code || !host) return {
        ok: false,
        reason: 'bad'
      };
      const r = await api('room.heartbeat', {
        code,
        host,
        force: !!force
      }, {
        keepalive: !!keepalive
      });
      if (!r.ok && r.reason === 'missing') {
        delete S.rooms[code];
        if (!S.gone[code]) S.gone[code] = 'closed';
        emit();
      }
      return r;
    },
    async loadRoom(code) {
      if (!code) return null;
      const r = await api('room.get', {
        code
      });
      if (!r.ok && r.reason === 'missing') {
        S.gone[code] = true;
        delete S.rooms[code];
        emit();
      }
      return r;
    },
    /* ── 손님 하트비트: 서버의 손님 소식 갱신 + 방 확인 (다른 기기가 이어받았으면 응답의 room.moved로 알게 됨) ── */
    async guestBeat(code, ticket) {
      if (!code || !ticket) return {
        ok: false,
        reason: 'bad'
      };
      const r = await api('room.guestbeat', {
        code,
        ticket
      });
      if (!r.ok && r.reason === 'missing') {
        S.gone[code] = true;
        delete S.rooms[code];
        emit();
      }
      return r;
    },
    async ice() {
      return api('rtc.ice', {});
    },
    /* ── 방 비밀번호는 서버가 확인합니다 (실패 횟수도 서버가 셉니다) ── */
    async tryPassword(code, password, client) {
      return api('room.try', {
        code,
        password,
        client
      });
    },
    async claim(code, pass, guestId, client, isAccount, takeover) {
      return api('room.claim', {
        code,
        pass,
        guestId,
        client,
        isAccount,
        takeover: !!takeover
      });
    },
    async leave(code, ticket) {
      return api('room.leave', {
        code,
        ticket
      });
    },
    async renameGuest(code, ticket, newId2, isAccount) {
      return api('room.rename', {
        code,
        ticket,
        newId: newId2,
        isAccount
      });
    },
    /* ── 친구 ── */
    pendingRing() {
      return S.ring;
    },
    async ringFriend(to) {
      if (!S.me || !to || S.me === to) return {
        ok: false
      };
      return api('friend.ring', {
        from: S.me,
        to
      });
    },
    async sendRequest(from, to) {
      return api('friend.request', {
        from,
        to
      });
    },
    async respond(id, by, accept) {
      const r = await api('friend.respond', {
        id,
        by,
        accept
      });
      if (r.ok) await S_.syncFriends(by);
      return r;
    },
    async cancel(id, by) {
      const r = await api('friend.cancel', {
        id,
        by
      });
      if (r.ok) await S_.syncFriends(by);
      return r;
    },
    async unfriend(a, b) {
      const r = await api('friend.unfriend', {
        a,
        b
      });
      if (r.ok) await S_.syncFriends(a);
      return r;
    }
  };
  return S_;
})();

/* ── 기기 쪽 상태: 계정별 데이터 / 손님 입장권 ── */
const Acct = {
  get(id) {
    const d = id && store.get(KEYS.acct(id)) || {};
    return {
      contacts: {},
      room: null,
      lastConn: null,
      joined: {},
      acked: [],
      ...d
    };
  },
  update(id, fn) {
    const d = Acct.get(id);
    const n = fn(d) || d;
    store.set(KEYS.acct(id), n);
    Srv.touch();
    return n;
  }
};
const Mine = {
  list() {
    const l = store.get(KEYS.mine, []);
    return Array.isArray(l) ? l : [];
  },
  add(id) {
    if (!id) return;
    const l = Mine.list().filter(x => x !== id);
    l.push(id);
    store.set(KEYS.mine, l);
  },
  remove(id) {
    store.set(KEYS.mine, Mine.list().filter(x => x !== id));
  }
};
const Guests = {
  all() {
    return store.get(KEYS.guests) || {};
  },
  get(code) {
    return Guests.all()[code] || null;
  },
  set(code, v) {
    const g = Guests.all();
    if (v) g[code] = v;else delete g[code];
    store.set(KEYS.guests, g);
    Srv.touch();
  }
};
/* ── 방장 방 카드 정리: 서버에서 사라진 방을 이 기기가 계속 가리키지 않게 ── */
const HOST_CLOSED_MSG = '10분 넘게 자리를 비워 방이 닫혔어요 · 새 방을 만들어 주세요';
const GUEST_CLOSED_MSG = '방이 닫혔어요 · 방장에게 새 링크를 받아 주세요';
function clearLocalRoom(me, code) {
  if (!me || !code) return false;
  const d = Acct.get(me);
  const hasRoom = !!(d.room && d.room.code === code);
  const hasLc = !!(d.lastConn && d.lastConn.kind === 'room' && d.lastConn.role === 'host' && d.lastConn.code === code);
  if (!hasRoom && !hasLc) return false;
  Acct.update(me, x => {
    if (hasRoom) x.room = null;
    if (hasLc) x.lastConn = null;
  });
  return true;
}
// 서버 기준으로 닫힌 방(gone)이거나 friends.sync의 myRoom과 다른 방이면 방 카드·방장 연결을 비웁니다.
// 돌려주는 값: 정리한 코드 중 내가 직접 없앤 게 아닌 것 (방장 안내 문구용)
function reconcileMyRoom(me) {
  if (!me) return [];
  const d = Acct.get(me);
  const codes = [];
  if (d.room && d.room.code) codes.push(d.room.code);
  if (d.lastConn && d.lastConn.kind === 'room' && d.lastConn.role === 'host' && d.lastConn.code && codes.indexOf(d.lastConn.code) < 0) codes.push(d.lastConn.code);
  if (!codes.length) return [];
  const info = Srv.myRoomInfo();
  const stale = code => {
    if (Srv.isGone(code)) return true;
    if (!info || info.id !== me) return false; // 서버가 아직 답하지 않았으면 보류
    if (info.room && info.room.code === code) return false;
    // 동기화를 보낸 뒤에 만든 방은 그 응답에 아직 없을 수 있어요
    if (d.room && d.room.code === code && d.room.createdAt && d.room.createdAt >= info.sentAt) return false;
    return true;
  };
  const closed = [];
  codes.filter(stale).forEach(code => {
    if (clearLocalRoom(me, code) && Srv.goneWhy(code) !== 'deleted') closed.push(code);
  });
  return closed;
}
function hostBeat(me, code, force, keepalive) {
  if (!me || !code) return Promise.resolve({
    ok: false,
    reason: 'bad'
  });
  return Srv.heartbeat(code, me, force, keepalive);
}
const identKey = s => !s ? null : s.kind === 'acct' ? 'acct:' + s.id : 'guest:' + s.code + ':' + s.id;
const channelOf = (me, conn) => conn.kind === 'friend' ? 'f-' + Srv.pairKey(me, conn.peer) : 'r-' + conn.code;
function contactState(me, id) {
  if (Srv.areFriends(me, id)) return 'friends';
  const q = Srv.between(me, id);
  if (q && q.status === 'pending') return q.from === me ? 'outgoing' : 'incoming';
  if (q && q.status === 'declined' && q.from === me) return 'declined';
  return 'saved';
}

/* ════════════════════════════════════════════════════════════════
 * 3. 탭 허브 Hub — 같은 브라우저의 탭들이 '누가 어떤 신원으로 어디에 있는지' 알려 줌.
 *    · 같은 계정이 다른 탭에서 이미 열려 있으면 다른 계정을 고르게 함 (두 탭 = 두 사람 시험)
 *    · 친구 목록의 접속 표시 / '나를 기다리는 중' 표시
 *    ▶ 실서비스: 서버 presence(WebSocket, Firestore onDisconnect 등)로 교체
 * ════════════════════════════════════════════════════════════════ */
const Hub = (() => {
  const INST = rid(10);
  const bc = HAS_BC ? new BroadcastChannel('lf.v2.hub') : null;
  const tabs = new Map();
  const me = {
    ident: null,
    id: null,
    where: 'boot'
  };
  const subs = new Set();
  const emit = () => subs.forEach(f => {
    try {
      f();
    } catch (e) {}
  });
  const post = t => {
    if (!bc) return;
    try {
      bc.postMessage({
        t,
        inst: INST,
        ...me,
        client: CLIENT,
        hidden: document.hidden,
        ts: now()
      });
    } catch (e) {}
  };
  if (bc) bc.onmessage = ev => {
    const m = ev.data;
    if (!m || m.inst === INST) return;
    if (m.t === 'probe') post('here');
    if (m.t === 'gone') tabs.delete(m.inst);else tabs.set(m.inst, {
      ...m,
      seen: now()
    });
    emit();
  };
  setInterval(() => {
    post('here');
    let changed = false;
    for (const [k, v] of tabs) if (now() - v.seen > (v.hidden ? 150000 : 8000)) {
      tabs.delete(k);
      changed = true;
    }
    if (changed) emit();
  }, 2500);
  window.addEventListener('pagehide', () => post('gone'));
  document.addEventListener('visibilitychange', () => post('here'));
  return {
    set(patch) {
      Object.assign(me, patch);
      post('here');
    },
    probe() {
      if (!bc) return Promise.resolve();
      post('probe');
      return new Promise(r => setTimeout(r, 380));
    },
    inUse(ident, where) {
      // where를 주면 그 채널(방)에서만 겹치는지 봄 — 같은 계정으로도 다른 방 두 개는 동시에 열 수 있게
      if (!ident) return false;
      return [...tabs.values()].some(t => t.ident === ident && (!where || t.where === where));
    },
    wheres(ident) {
      return !ident ? [] : [...tabs.values()].filter(t => t.ident === ident).map(t => t.where);
    },
    clientClash() {
      return [...tabs.values()].some(t => t.client === CLIENT);
    },
    status(id) {
      const list = [...tabs.values()].filter(t => t.id === id);
      if (!list.length) return null;
      return list.find(t => t.where && /^[fr]-/.test(t.where)) || list[0];
    },
    subscribe(f) {
      subs.add(f);
      return () => subs.delete(f);
    }
  };
})();
function presenceOf(me, id) {
  const t = Hub.status(id);
  if (!t) return 'off';
  if (t.where === 'f-' + Srv.pairKey(me, id)) return 'wait';
  return t.hidden ? 'away' : 'on';
}
function useSrvTick(withHub = true) {
  const [t, setT] = useState(0);
  useEffect(() => {
    const a = Srv.subscribe(() => setT(x => x + 1));
    const b = withHub ? Hub.subscribe(() => setT(x => x + 1)) : () => {};
    return () => {
      a();
      b();
    };
  }, []);
  return t;
}

/* ════════════════════════════════════════════════════════════════
 * 4. Transport 레이어 — WebRTC (PeerJS 시그널링 + STUN)
 *   채널 단위: 친구 'f-<a~b>' / 초대 방 'r-<코드>'
 *   Peer ID 규칙 (양쪽이 같은 값으로 계산 — 서버에 물어볼 필요 없음)
 *     방   : lf2-r-<코드>-host / lf2-r-<코드>-guest
 *     친구 : lf2-f-<쌍 해시>-<내 아이디 해시>
 *   인터페이스:
 *     connect() / disconnect() / setPeer(id)
 *     sendExpression(expr) sendEmoji(e) sendMessage(t) sendPresence(p) sendVoiceLevel(l)
 *     setMic(stream|null) — 실제 음성 송신 / onRemoteStream(stream) — 받은 소리
 *     onReceive(handler): unsubscribe  handler({type, from, to, payload, ts})
 * ════════════════════════════════════════════════════════════════ */
const PEER_OPTS = {
  debug: 1,
  config: {
    iceServers: [{
      urls: 'stun:stun.l.google.com:19302'
    }, {
      urls: 'stun:stun1.l.google.com:19302'
    }, {
      urls: 'stun:global.stun.twilio.com:3478'
    }]
  }
};

/* TURN (선택): 서버에 Cloudflare TURN이 설정돼 있으면 STUN 뒤에 붙임 → 회사망(UDP 차단)에서도 443/TLS로 직접 연결·음성.
 * 설정이 없으면 빈 목록 → 지금과 똑같이 STUN만. 탭마다 한 번 받아 두고 재사용 (없을 때는 10분 뒤 다시 물어봄) */
async function loadIce() {
  const c = sstore.get(KEYS.ice);
  if (c && c.exp > now() && Array.isArray(c.servers)) return c.servers;
  let servers = [];
  try {
    const r = await withTimeout(Srv.ice(), 2500, 'ice');
    if (r && r.ok && Array.isArray(r.iceServers)) servers = r.iceServers.filter(x => x && x.urls);
  } catch (e) {}
  sstore.set(KEYS.ice, {
    servers,
    exp: now() + (servers.length ? 50 : 10) * 60 * 1000
  });
  return servers;
}
const killPeer = p => {
  p.__dead = true;
  try {
    p.destroy();
  } catch (e) {}
}; // 다시 붙지 않게 표시한 뒤 없앰
// 걸린 음성 통화(MediaConnection)의 상태: 이어짐 / 잇는 중 / 끊김
const callState = c => {
  const pc = c && c.peerConnection;
  const s = pc ? String(pc.iceConnectionState || '') : '';
  return s === 'connected' || s === 'completed' ? 'ok' : s === 'failed' || s === 'closed' ? 'dead' : 'trying';
};
class PeerTransport {
  constructor({
    selfId,
    peerId,
    channel,
    role,
    seatKey,
    targets,
    onStatus,
    onRemoteStream
  }) {
    this.selfId = selfId;
    this.peerId = peerId || null;
    this.ch = channel;
    this.role = role || null;
    this.seatKey = seatKey || role || '';
    this.handlers = new Set();
    this.peer = null;
    this.conns = new Map(); // PeerJS id -> DataConnection
    this.targets = new Map(); // PeerJS id -> 참가자 아이디
    this.dialAt = new Map(); // PeerJS id -> 마지막으로 걸어 본 시각
    this.blocked = new Set(); // 내보낸 사람
    this.open = false;
    this.destroyed = false;
    this.myId = null;
    this.localStream = null;
    this.outCalls = new Map();
    this.inCalls = [];
    this.callAt = new Map();
    this.remoteAt = 0;
    this.remoteFrom = null; // 음성 진단용
    this.onStatus = onStatus || null;
    this.onRemoteStream = onRemoteStream || null;
    this.timer = 0;
    this.openedAt = 0;
    this.startedAt = now();
    this.stats = {
      dials: [],
      errs: []
    }; // 진단용 (?diag)
  }
  _id(who) {
    if (this.ch.startsWith('r-')) return `lf2-${this.ch}-${who}`;
    return `lf2-f-${hash53(this.ch.slice(2), 11)}-${hash53(who, 13)}`;
  }
  _myKey() {
    return this.ch.startsWith('r-') ? this.seatKey || this.role || 'host' : this.selfId;
  }
  _status(s) {
    try {
      this.onStatus && this.onStatus(s);
    } catch (e) {}
  }
  get connPeer() {
    return this.conns.size === 1 ? [...this.conns.keys()][0] : null;
  }
  get connPeers() {
    return [...this.conns.keys()];
  }
  get connected() {
    return this.conns.size > 0;
  }

  /* 사람마다 붙은 선이 다 있는지 — 하나라도 비어 있으면 그 사람은 P2P로 못 받으니 중계도 함께 씁니다.
   * (손님끼리는 두 휴대폰의 ICE가 막혀 P2P가 안 열리는 일이 흔합니다. 그때 방장만 둘 다 보고
   *  손님끼리는 서로 안 보이던 문제의 원인) */
  missing(to) {
    const hole = pid => {
      const c = this.conns.get(pid);
      return !(c && c.open);
    };
    if (to) {
      for (const [pid, id] of this.targets) if (id === to) return hole(pid);
      return false; // 목록에 없는 사람이면 판단하지 않음
    }
    for (const pid of this.targets.keys()) if (hole(pid)) return true;
    return false;
  }

  /* targets: [{ id, key }] — 방은 자리 키(host/guest/guest2/guest3), 친구는 상대 아이디 */
  setTargets(list) {
    const map = new Map();
    for (const t of list || []) {
      if (!t || !t.id || t.id === this.selfId) continue;
      if (this.blocked.has(t.id)) continue;
      map.set(this._id(t.key || t.id), t.id);
    }
    const removed = [...this.targets.keys()].filter(pid => !map.has(pid));
    this.targets = map;
    for (const pid of removed) {
      const c = this.conns.get(pid);
      if (c) {
        try {
          c.close();
        } catch (e) {}
        this.conns.delete(pid);
        this._status('lost');
      }
      const call = this.outCalls.get(pid);
      if (call) {
        try {
          call.close();
        } catch (e) {}
        this.outCalls.delete(pid);
      }
    }
    this._tick();
  }
  setPeer(id) {
    this.setTargets(id ? [{
      id,
      key: id
    }] : []);
  }
  dropPeer(participantId) {
    if (participantId) this.blocked.add(participantId);
    for (const [pid, id] of [...this.targets.entries()]) {
      if (participantId && id !== participantId) continue;
      const c = this.conns.get(pid);
      if (c) {
        try {
          c.close();
        } catch (e) {}
        this.conns.delete(pid);
      }
      const call = this.outCalls.get(pid);
      if (call) {
        try {
          call.close();
        } catch (e) {}
        this.outCalls.delete(pid);
      }
      this.targets.delete(pid);
    }
    this._status('lost');
  }
  connect() {
    const mine = this._id(this._myKey());
    this.myId = mine;
    return loadIce().then(extra => new Promise((resolve, reject) => {
      if (this.destroyed) {
        reject(tagErr('cancelled'));
        return;
      }
      const opts = extra.length ? {
        ...PEER_OPTS,
        config: {
          ...PEER_OPTS.config,
          iceServers: PEER_OPTS.config.iceServers.concat(extra)
        }
      } : PEER_OPTS;
      let settled = false;
      let p = null;
      const done = (fn, v) => {
        if (settled) return;
        settled = true;
        clearTimeout(to);
        fn(v);
      };
      const to = setTimeout(() => done(reject, tagErr('peer-timeout')), 16000);
      const spawn = attempt => {
        if (this.destroyed) return;
        try {
          p = new Peer(mine, opts);
        } catch (e) {
          done(reject, e);
          return;
        }
        this.peer = p;
        p.on('open', () => {
          this.open = true;
          this._status('ready');
          clearInterval(this.timer);
          this.timer = setInterval(() => this._tick(), 1400);
          this._tick();
          done(resolve);
        });
        p.on('error', e => {
          const type = e && e.type || 'peer-error';
          if (!this.open) {
            // 새로고침 직후·다른 기기로 넘어온 직후엔 이전 창이 같은 아이디를 잠시 쥐고 있을 수 있어 길게(약 80초) 다시 시도
            if (type === 'unavailable-id' && attempt < 30) {
              const dead = p;
              setTimeout(() => {
                killPeer(dead);
                spawn(attempt + 1);
              }, 2600);
              return;
            }
            this._status('error');
            done(reject, Object.assign(tagErr(type), {
              peerType: type
            }));
          } else if (type === 'peer-unavailable') {
            this._status('waiting');
          } else if (type === 'unavailable-id') {/* 지난 소켓이 남아 있던 경우 — 무시 */} else {
            this.stats.errs.push('peer:' + type);
            this._status('error');
          }
        });
        p.on('connection', c => this._bind(c, false));
        p.on('call', call => {
          // 상대가 건 음성(상대 마이크 → 나): 받기만 하고, 내 소리는 내가 따로 건 통화로 보냄 (양쪽이 각자 송신)
          if (this.destroyed) {
            try {
              call.close();
            } catch (e) {}
            return;
          }
          this.inCalls = this.inCalls.filter(x => {
            if (x.peer !== call.peer) return true;
            try {
              x.close();
            } catch (e) {}
            return false;
          });
          this.inCalls.push(call);
          try {
            call.answer();
          } catch (e) {}
          const from = this.targets.get(call.peer) || call.peer;
          // ontrack 은 PeerJS 가 'stream' 으로 알려 주지만, answer 타이밍에 따라 그 사건이 안 올 때가 있어
          //  1.5초 뒤에도 소리가 안 붙었으면 연결된 트랙에서 직접 스트림을 만들어 씁니다.
          call.on('stream', s => {
            call.__gotStream = true;
            this._remote(s, from);
          });
          try {
            const pc0 = call.peerConnection;
            if (pc0 && pc0.addEventListener) {
              const check = () => setTimeout(() => {
                if (call.__gotStream || this.destroyed) return;
                try {
                  const tracks = pc0.getReceivers().map(r => r.track).filter(t => t && t.kind === 'audio' && t.readyState === 'live');
                  if (tracks.length) {
                    call.__gotStream = true;
                    this._remote(new MediaStream(tracks), from);
                  }
                } catch (e) {}
              }, 1500);
              pc0.addEventListener('track', check);
              check();
            }
          } catch (e) {}
          call.on('close', () => {
            this.inCalls = this.inCalls.filter(x => x !== call);
          });
          call.on('error', () => {
            this.inCalls = this.inCalls.filter(x => x !== call);
          });
          if (this.localStream) this._call(call.peer);
        });
        p.on('disconnected', () => {
          if (this.destroyed || p.__dead) return;
          try {
            p.reconnect();
          } catch (e) {}
          this._status('waiting');
        });
        p.on('close', () => {
          if (!this.destroyed) this._status('closed');
        });
      };
      spawn(0);
    }));
  }

  /* 붙어 있지 않은 사람에게 다시 걸기 — 두 쪽이 동시에 걸지 않도록 Peer ID가 작은 쪽만 겁니다 */
  _tick() {
    if (this.destroyed || !this.open || !this.peer || this.peer.destroyed) return;
    for (const [pid, id] of this.targets) {
      if (this.blocked.has(id)) continue;
      const c = this.conns.get(pid);
      if (this.localStream) this._call(pid); // 데이터 채널과 상관없이 음성 길은 계속 시도
      if (c && c.open) continue;
      if (c) {
        try {
          c.close();
        } catch (e) {}
        this.conns.delete(pid);
      }
      // 작은 쪽이 먼저 겁니다. 큰 쪽은 6초 뒤부터 반대 방향으로도 걸어,
      //  한 방향 ICE만 막힌 망(휴대폰끼리 같은 공유기 등)에서도 선이 열리게 합니다.
      const bigger = String(this.myId) > String(pid);
      if (bigger && now() - this.startedAt < 6000) continue;
      if (now() - (this.dialAt.get(pid) || 0) < (bigger ? 12000 : 8000)) continue;
      this.dialAt.set(pid, now());
      try {
        const conn = this.peer.connect(pid, {
          reliable: true,
          serialization: 'json',
          metadata: {
            id: this.selfId
          }
        });
        conn.__out = true;
        this.stats.dials.push(pid);
        if (this.stats.dials.length > 20) this.stats.dials.shift();
        this._bind(conn, true);
      } catch (e) {
        this.stats.errs.push('dial:' + String(e).slice(0, 60));
      }
    }
  }
  _bind(c, out) {
    c.on('open', () => {
      if (this.destroyed) {
        try {
          c.close();
        } catch (e) {}
        return;
      }
      const prev = this.conns.get(c.peer);
      if (prev && prev !== c && prev.open) {
        try {
          c.close();
        } catch (e) {}
        return;
      }
      this.conns.set(c.peer, c);
      this.openedAt = now();
      this._status('connected');
      this._send('hello', {
        id: this.selfId
      }, null, c);
      if (this.localStream) this._call(c.peer);
    });
    c.on('data', m => this._in(m));
    c.on('close', () => {
      if (this.conns.get(c.peer) === c) {
        this.conns.delete(c.peer);
        this._endCall(c.peer);
        this._status('lost');
      }
    });
    c.on('error', e => {
      this.stats.errs.push('conn:' + String(e && (e.type || e.message) || e).slice(0, 60));
      if (this.conns.get(c.peer) === c) this.conns.delete(c.peer);
    });
  }

  /* to: 참가자 아이디(없으면 모두에게) — mid 를 넘기면 중계로 같은 소식을 함께 보낼 때
   * 받는 쪽이 한 번만 알아듣습니다(같은 mid 는 두 번 세지 않음) */
  _send(type, payload, to, onlyConn, mid) {
    const msg = {
      v: 2,
      type,
      ch: this.ch,
      from: this.selfId,
      to: to || null,
      payload,
      ts: now(),
      mid: mid || rid(10)
    };
    const list = onlyConn ? [onlyConn] : [...this.conns.values()];
    let sent = 0;
    for (const c of list) {
      if (!c || !c.open) continue;
      if (to) {
        const tid = this.targets.get(c.peer);
        if (!onlyConn && tid && tid !== to) continue;
      }
      try {
        c.send(msg);
        sent++;
      } catch (e) {}
    }
    return sent > 0;
  }
  _in(m) {
    if (!m || m.v !== 2 || m.ch !== this.ch || m.from === this.selfId) return;
    this.handlers.forEach(h => {
      try {
        h(m);
      } catch (e) {}
    });
  }
  reconnect() {
    for (const [pid, c] of [...this.conns.entries()]) {
      try {
        c.close();
      } catch (e) {}
      this.conns.delete(pid);
      this._endCall(pid);
    }
    this.dialAt.clear();
    this._status('lost');
    this._tick();
  }
  sendExpression(expr, to) {
    this._send('expr', packExpr(expr), to);
  }
  sendEmoji(emoji) {
    this._send('emoji', {
      emoji
    });
  }
  sendMessage(text) {
    this._send('msg', {
      text
    });
  }
  sendPresence(p) {
    this._send('presence', p);
  }
  sendVoiceLevel(level) {
    this._send('voice', {
      level: Math.round(level * 100) / 100
    });
  }
  onReceive(handler) {
    this.handlers.add(handler);
    return () => this.handlers.delete(handler);
  }

  /* ── 음성 (WebRTC 오디오, 사람마다 한 줄) ── */
  setMic(stream) {
    const next = stream || null;
    if (next !== this.localStream) {
      for (const [pid, c] of [...this.outCalls.entries()]) {
        try {
          c.close();
        } catch (e) {}
        this.outCalls.delete(pid);
      }
    }
    this.localStream = next;
    // 데이터 채널이 아직(혹은 끝내) 안 열려도 음성은 걸어 봅니다 — 소리는 데이터 채널이 아니라 따로 붙기 때문입니다.
    // (예전엔 conns 가 비면 영영 안 걸어서, 한쪽만 연결된 기기에서 마이크가 먹통이 됐습니다)
    if (this.localStream) for (const pid of this.targets.keys()) this._call(pid);
  }
  _remote(s, from) {
    if (!s || !this.onRemoteStream) return;
    const mine = this.localStream;
    if (mine && (s === mine || s.id === mine.id || s.getTracks().some(t => mine.getTracks().indexOf(t) >= 0))) return;
    if (!s.getAudioTracks().length) return; // 소리 없는 스트림은 스피커에 붙이지 않음
    this.remoteAt = now();
    this.remoteFrom = from || null;
    this.onRemoteStream(s, from || null);
  }
  /* 내 마이크 → 그 사람. 1.4초마다 점검: 끊겼거나 15초 넘게 안 붙었으면 다시 겁니다 */
  _call(pid) {
    if (!pid || !this.peer || this.peer.destroyed || !this.localStream) return;
    if (!this.targets.has(pid) && !this.conns.has(pid)) return; // 이 방 사람에게만
    const c = this.outCalls.get(pid);
    if (c) {
      const st = callState(c);
      if (st === 'ok') return;
      const wait = st === 'trying' ? 15000 : 6000; // 끊긴 통화는 6초 쉬었다 다시 (상대 통화 서버를 너무 자주 두드리지 않게)
      if (now() - (this.callAt.get(pid) || 0) < wait) return;
      try {
        c.close();
      } catch (e) {}
      this.outCalls.delete(pid);
    }
    try {
      const call = this.peer.call(pid, this.localStream);
      if (!call) return;
      this.outCalls.set(pid, call);
      if (!this.callAt) this.callAt = new Map();
      this.callAt.set(pid, now());
      call.on('close', () => {
        if (this.outCalls.get(pid) === call) this.outCalls.delete(pid);
      });
      call.on('error', () => {
        if (this.outCalls.get(pid) === call) this.outCalls.delete(pid);
      });
    } catch (e) {}
  }
  _endCall(pid) {
    const c = this.outCalls.get(pid);
    this.outCalls.delete(pid);
    if (c) {
      try {
        c.close();
      } catch (e) {}
    }
  }
  _hangup() {
    for (const pid of [...this.outCalls.keys()]) this._endCall(pid);
  }
  disconnect() {
    if (this.destroyed) return;
    this.destroyed = true;
    clearInterval(this.timer);
    this._hangup();
    this.inCalls.forEach(c => {
      try {
        c.close();
      } catch (e) {}
    });
    this.inCalls = [];
    this._send('bye', {});
    this.open = false;
    for (const c of this.conns.values()) {
      try {
        c.close();
      } catch (e) {}
    }
    this.conns.clear();
    if (this.peer) killPeer(this.peer);
    this.handlers.clear();
  }
}

/* 중계 '길' — 앞의 길이 막히면 다음 길로 넘어갑니다.
 *   e: 우리 도메인 /rt  → Vercel 리라이트가 PubNub 으로 그대로 넘깁니다.
 *      회사 프록시는 '앱이 열린 우리 도메인'은 통과시키므로, 외부 중계 도메인이 막힌 망에서도 지나갑니다.
 *   d: PubNub 직접(ps.pndsn.com) — 외부 도메인이 열려 있으면 가장 짧은 길
 *   f: 우리 도메인 /api/relay 서버 함수 — /rt 리라이트까지 막힌 망의 마지막 길
 */
const RELAY_PATHS = {
  e: '/rt',
  d: 'https://ps.pndsn.com',
  f: '/api/relay'
};
const RELAY_HOLD = {
  e: 30000,
  d: 45000,
  f: 9000
}; // 구독 한 번을 붙들고 기다리는 시간
const RELAY_KEYS = {
  pub: 'demo',
  sub: 'demo'
};
const RELAY_GRACE = 400; // P2P가 열릴 시간을 아주 짧게만 (중계는 바로 옆에서 대기)
const RELAY_EXPR_MS = 150; // 중계에서는 표정 ≈6.6Hz (P2P는 15Hz 그대로) — 뚝뚝 끊겨 보이지 않게
const RELAY_EXPR_MS_F = 250; // 서버 함수 길('f')만 Vercel 호출을 아끼려고 4Hz
const RELAY_FLUSH_MS = 180; // 모아 보내는 간격
/* 표정 배열(packExpr) 채널별 합치기 — 중계 4Hz 사이에 스친 표정이 사라지지 않도록 최댓값을 모읍니다.
 * tilt·look 처럼 부호가 있는 채널은 '나중 값'을 씁니다. */
const EXPR_PEAK = ['blinkL', 'blinkR', 'smile', 'squint', 'jaw', 'frown', 'browUp', 'tongue', 'winkL', 'winkR'];
const mixExprArr = (a, b) => {
  if (!Array.isArray(b)) return a;
  if (!Array.isArray(a)) return b.slice();
  const out = a.slice();
  EXPR_KEYS.forEach((k, i) => {
    const x = +(b[i] || 0);
    if (!Number.isFinite(x)) return;
    const y = +(out[i] || 0);
    out[i] = EXPR_PEAK.indexOf(k) >= 0 ? Math.max(y, x) : x;
  });
  return out;
};
const relayTopic = ch => 'lf2r' + hash53('lf2-relay-v1|' + ch, 29);
/* f(서버 함수) 길은 PubNub 모양이 아니라 함수가 정한 모양으로 부릅니다 */
const relaySubUrl = (p, topic, tt, tr, uuid) => p === 'f' ? `/api/relay?t=${topic}&tt=${tt || 0}${tt && tr != null ? `&tr=${tr}` : ''}&u=${uuid}` : `${RELAY_PATHS[p]}/v2/subscribe/${RELAY_KEYS.sub}/${topic}/0?tt=${tt || 0}${tt && tr != null ? `&tr=${tr}` : ''}&uuid=${uuid}`;
const relayPubUrl = (p, topic, uuid) => p === 'f' ? `/api/relay?t=${topic}&u=${uuid}` : `${RELAY_PATHS[p]}/publish/${RELAY_KEYS.pub}/${RELAY_KEYS.sub}/0/${topic}/0?uuid=${uuid}`;
try {
  window.__lfRelay = window.__lfRelay || {
    tx: 0,
    rx: 0,
    err: 0,
    at: 0
  };
} catch (e) {} // ?diag 진단용
const relayStat = k => {
  try {
    window.__lfRelay[k] += 1;
    window.__lfRelay.at = now();
  } catch (e) {}
};
const markT = k => {
  try {
    if (location.search.indexOf('diag') >= 0) {
      window.__lfT = window.__lfT || {};
      if (!window.__lfT[k]) window.__lfT[k] = now();
    }
  } catch (e) {}
};
const utf8enc = new TextEncoder();
const utf8dec = new TextDecoder();
const hasSubtle = () => {
  try {
    return !!(window.crypto && crypto.subtle && crypto.getRandomValues);
  } catch (e) {
    return false;
  }
};
const toB64 = buf => {
  const b = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let s = '';
  for (let i = 0; i < b.length; i++) s += String.fromCharCode(b[i]);
  return btoa(s);
};
const fromB64 = s => {
  const t = atob(String(s));
  const u = new Uint8Array(t.length);
  for (let i = 0; i < t.length; i++) u[i] = t.charCodeAt(i);
  return u;
};
async function relayKeyOf(ch) {
  const raw = await crypto.subtle.digest('SHA-256', utf8enc.encode('lf2-relay-v1|' + ch));
  return crypto.subtle.importKey('raw', raw, {
    name: 'AES-GCM'
  }, false, ['encrypt', 'decrypt']);
}
async function relaySeal(key, obj) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({
    name: 'AES-GCM',
    iv
  }, key, utf8enc.encode(JSON.stringify(obj)));
  return toB64(iv) + '.' + toB64(ct);
}
async function relayOpen(key, box) {
  const s = String(box || '');
  const i = s.indexOf('.');
  if (i < 1) return null;
  const pt = await crypto.subtle.decrypt({
    name: 'AES-GCM',
    iv: fromB64(s.slice(0, i))
  }, key, fromB64(s.slice(i + 1)));
  return JSON.parse(utf8dec.decode(pt));
}
class RelayTransport {
  constructor({
    selfId,
    peerId,
    channel,
    role,
    onStatus,
    onReceive
  }) {
    this.selfId = selfId;
    this.peerId = peerId || null;
    this.ch = channel;
    this.role = role || null;
    this.handlers = new Set();
    this.destroyed = false;
    this.ready = false;
    this.topic = relayTopic(channel);
    this.uuid = 'lf' + rid(12);
    this.key = null;
    this.state = 'idle';
    this.onStatus = onStatus || null;
    this.onReceive = onReceive || null;
    this.q = [];
    this.pq = [];
    this.busy = false;
    this.nowBusy = false;
    this.timer = 0;
    this.fails = 0;
    this.lastExprAt = 0;
    this.lastTx = 0;
    this.heard = false;
    this.ac = null;
    this.seen = new Set();
    // 길별 구독 상태 — 되는 길을 고르는 게 아니라 '여러 길로 동시에' 듣습니다(상대가 어느 길로 보내도 받도록)
    this.subs = {
      e: {
        tt: 0,
        tr: null,
        fails: 0,
        on: false,
        ac: null
      },
      d: {
        tt: 0,
        tr: null,
        fails: 0,
        on: false,
        ac: null
      },
      f: {
        tt: 0,
        tr: null,
        fails: 0,
        on: false,
        ac: null
      }
    };
    // 테스트 빌드(정적 호스팅)에는 우리 도메인의 중계 함수(/rt, /api/relay)가 없어 404만 남습니다 → PubNub 직접 길만 씁니다
    this.pub = window.__LF_LOCAL_API ? 'd' : 'e'; // 지금 보내는 길 (막히면 다음 길로)
    this.pubBad = {}; // 길별 마지막 실패 시각
    this.pathOk = {}; // 한 번이라도 응답한 길
    this.startedF = false; // 서버 함수 길을 깨웠는지
    this.retryT = 0;
  }
  _status(s) {
    if (this.state === s) return;
    this.state = s;
    try {
      this.onStatus && this.onStatus(s);
    } catch (e) {}
  }
  get connected() {
    return this.ready;
  }
  async connect() {
    if (this.destroyed) return false;
    if (!hasSubtle()) {
      this._status('off');
      return false;
    }
    try {
      this.key = await relayKeyOf(this.ch);
    } catch (e) {
      this._status('off');
      return false;
    }
    if (this.destroyed) return false;
    this.timer = setInterval(() => {
      this._flush();
    }, RELAY_FLUSH_MS);
    if (!window.__LF_LOCAL_API) this._loop('e');
    this._loop('d');
    // 아직 아무 길도 안 열렸으면 15초마다 다시 (출발 때 잠깐 막힌 망도 스스로 풀리게)
    this.retryT = setInterval(() => {
      if (this.destroyed || this.ready) return;
      if (!window.__LF_LOCAL_API) this._loop('e');
      this._loop('d');
    }, 15000);
    return true;
  }

  /* 같은 도메인 서버 함수 길 — 리라이트(/rt)까지 막힌 망의 마지막 길 */
  _startFunction() {
    if (this.startedF || this.destroyed || window.__LF_LOCAL_API) return;
    this.startedF = true;
    this._loop('f');
  }
  async _loop(p) {
    const S = this.subs[p];
    if (!S || S.on || this.destroyed) return;
    S.on = true;
    while (!this.destroyed) {
      let ok = false,
        aborted = false;
      const hold = RELAY_HOLD[p] || 30000;
      try {
        const ac = new AbortController();
        S.ac = ac;
        this.ac = ac;
        const to = setTimeout(() => {
          aborted = true;
          try {
            ac.abort();
          } catch (e) {}
        }, hold);
        const r = await fetch(relaySubUrl(p, this.topic, S.tt, S.tr, this.uuid), {
          cache: 'no-store',
          signal: ac.signal
        });
        clearTimeout(to);
        if (r.ok) {
          const j = await r.json();
          ok = true;
          this.pathOk[p] = true;
          try {
            window.__lfRelay.path = p;
          } catch (e) {}
          if (j && j.t && j.t.t) {
            S.tt = j.t.t;
            if (j.t.r != null) S.tr = j.t.r;
          }
          if (!this.ready) {
            this.ready = true;
            markT('relayReady');
            this._status('relay');
          }
          S.fails = 0;
          this.fails = 0;
          const msgs = j && j.m || [];
          if (msgs.length) relayStat('raw');
          for (const m of msgs) this._in(m && (m.d !== undefined ? m.d : m.message), p);
        }
      } catch (e) {
        if (aborted && !this.destroyed) ok = true;
      } // 내가 끊은 조용함 → 바로 다시
      if (!ok && !this.destroyed) {
        S.fails += 1;
        // 우리 도메인 길이 안 되면 서버 함수 길을 깨우고, 그래도 안 되면 이 길은 접습니다(다른 길은 계속)
        if (p === 'e' && S.fails >= 2) this._startFunction();
        if (S.fails >= 3 && !this.pathOk[p]) break;
        await new Promise(res => setTimeout(res, Math.min(6000, 400 * S.fails)));
      }
    }
    S.on = false;
  }
  async _in(msg, path) {
    if (!msg || this.destroyed || !this.key) return;
    let data = null;
    try {
      data = await relayOpen(this.key, msg.p);
    } catch (e) {
      relayStat('dcy');
      return;
    }
    if (!data) return;
    const arr = Array.isArray(data) ? data : [data];
    for (const m of arr) {
      if (!m || m.v !== 2 || m.ch !== this.ch || m.from === this.selfId) {
        relayStat('skip');
        continue;
      }
      if (m.mid) {
        if (this.seen.has(m.mid)) continue;
        this.seen.add(m.mid);
        if (this.seen.size > 600) {
          let n = 0;
          for (const v of this.seen) {
            this.seen.delete(v);
            if (++n > 300) break;
          }
        }
      }
      this.heard = true;
      relayStat('rx');
      try {
        this.onReceive && this.onReceive(m);
      } catch (e) {}
      this.handlers.forEach(h => {
        try {
          h(m);
        } catch (e) {}
      });
    }
  }
  _send(type, payload, mid) {
    if (this.destroyed || !this.key) return false;
    // 인사(hello)는 곧바로, 그냥 하트비트는 상대를 모를 때 3초에 한 번만
    if (type === 'presence') {
      const hello = !!(payload && payload.hello);
      if (hello) {
        if (now() - (this.helloAt || 0) < 600) return false;
        this.helloAt = now();
      } else if (!this.peerId && !this.heard) {
        if (now() - (this.soloAt || 0) < 3000) return false;
        this.soloAt = now();
      }
    }
    if (type === 'expr' && !this.peerId && !this.heard) return false; // 아무도 없을 땐 표정 안 보냄
    if (type === 'expr') {
      const t = now();
      this.exprSeen = (this.exprSeen || 0) + 1;
      if (t - this.lastExprAt < (this.pub === 'f' ? RELAY_EXPR_MS_F : RELAY_EXPR_MS)) {
        // 보낼 때가 아니면 채널별 최댓값만 모아 둡니다 — 4Hz 사이에 스친 메롱·뽀뽀도 다음 묶음에 실려 갑니다
        this.exprHold = mixExprArr(this.exprHold, payload);
        return false;
      }
      payload = mixExprArr(payload, this.exprHold);
      this.exprHold = null;
      this.lastExprAt = t;
      this.exprQueued = (this.exprQueued || 0) + 1;
    }
    const m = {
      v: 2,
      type,
      ch: this.ch,
      from: this.selfId,
      to: this.peerId,
      payload,
      ts: now(),
      mid: mid || rid(10)
    };
    const last = this.q[this.q.length - 1];
    if (type === 'expr' && last && last.type === 'expr') {
      this.q[this.q.length - 1] = m; // 밀린 표정은 최신 것만
    } else if (type === 'emoji' || type === 'msg' || type === 'pin' || type === 'note' || type === 'note-down' || type === 'bye' || type === 'presence' && payload && payload.hello) {
      this._now(m); // 고정 이모지·한 줄·인사·작별은 줄을 건너뛰고 곧바로
    } else {
      this.q.push(m);
    }
    if (this.q.length > 32) this.q.splice(0, this.q.length - 32);
    return true;
  }

  /* 이모지·한 줄·첫 인사는 표정 묶음 뒤에 서지 않고 곧바로 나갑니다 */
  _now(m) {
    this.pq.push(m);
    this._drainNow();
  }
  async _drainNow() {
    if (this.destroyed || !this.key || this.nowBusy || !this.pq.length) return;
    this.nowBusy = true;
    const batch = this.pq.splice(0, 6);
    try {
      const box = await relaySeal(this.key, batch);
      await this._publish(box);
      if (batch.some(x => x.type === 'presence')) markT('txPresence');
    } catch (e) {
      relayStat('err');
      this.q = batch.concat(this.q).slice(-32); // 실패하면 다음 묶음에 태워 다시
    } finally {
      this.nowBusy = false;
      if (this.pq.length) setTimeout(() => this._drainNow(), 30);
    }
  }
  async _flush() {
    if (this.destroyed || !this.key || !this.q.length) return;
    if ((this.inflight || 0) >= 2) return; // 두 개까지는 동시에 — 느린 응답 하나가 표정을 세워 두지 않게
    const batch = this.q.splice(0, 8);
    this.inflight = (this.inflight || 0) + 1;
    this.busy = this.inflight > 0;
    const t0 = now();
    try {
      const box = await relaySeal(this.key, batch);
      await this._publish(box);
      this.lastTx = now();
      this.lastPubMs = now() - t0;
      if (batch.some(x => x.type === 'presence')) markT('txPresence');
    } catch (e) {
      relayStat('err');
      // 오래된 표정은 버리고(어차피 지난 표정) 최신 것만 다음 묶음에 태웁니다
      const keep = batch.filter(x => x.type !== 'expr');
      const lastExpr = batch.filter(x => x.type === 'expr').pop();
      if (lastExpr) keep.push(lastExpr);
      this.q = (keep.length ? keep : batch).concat(this.q).slice(-24);
    } finally {
      this.inflight = Math.max(0, (this.inflight || 1) - 1);
      this.busy = this.inflight > 0;
    }
  }

  /* 지금 되는 길로 보냅니다. 그 길이 막히면 다음 길(d → f)로 넘어가고, 넘어간 길을 기억합니다.
   *  · 4초 안에 응답이 없으면 그 길은 '막힌 길'로 보고 다음 길로 — 한 요청이 멈춰서
   *    뒤따르는 인사·이모지까지 줄줄이 서는 일을 막습니다. */
  async _publish(box) {
    const order = [this.pub].concat((window.__LF_LOCAL_API ? ['d'] : ['e', 'd', 'f']).filter(x => x !== this.pub));
    let lastErr = null;
    for (const p of order) {
      if (now() - (this.pubBad[p] || 0) < 8000 && p !== this.pub) continue; // 방금 실패한 길은 8초 건너뜀
      const t0 = now();
      const ac = new AbortController();
      const to = setTimeout(() => {
        try {
          ac.abort();
        } catch (e) {}
      }, 1500);
      try {
        const r = await fetch(relayPubUrl(p, this.topic, this.uuid), {
          method: 'POST',
          cache: 'no-store',
          signal: ac.signal,
          headers: {
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({
            p: box
          })
        });
        clearTimeout(to);
        if (!r.ok) throw new Error('relay-' + r.status);
        this.pub = p;
        relayStat('tx');
        try {
          const ms = now() - t0;
          window.__lfRelay.pubMs = ms;
          window.__lfRelay.pubMax = Math.max(window.__lfRelay.pubMax || 0, ms);
        } catch (e) {}
        return p;
      } catch (e) {
        clearTimeout(to);
        lastErr = e;
        this.pubBad[p] = now();
      }
    }
    throw lastErr || new Error('relay-no-path');
  }
  setPeer(id) {
    this.peerId = id || null;
  }
  onReceive(handler) {
    this.handlers.add(handler);
    return () => this.handlers.delete(handler);
  }
  disconnect() {
    this.destroyed = true;
    clearInterval(this.timer);
    clearInterval(this.retryT);
    for (const k of ['e', 'd', 'f']) {
      try {
        this.subs[k].ac && this.subs[k].ac.abort();
      } catch (e) {}
    }
    try {
      this.ac && this.ac.abort();
    } catch (e) {}
    this.handlers.clear();
    this.q = [];
  }
}

/* ── 두 길을 함께 들고 있는 전송 계층 (여러 사람) ──
 *   보내기: P2P가 열려 있으면 P2P(사람마다 한 줄), 아니면 중계(방 하나 = 채널 하나로 모두에게).
 *   받기: 둘 다 듣고, 같은 메시지는 한 번만 넘깁니다. 누가 보냈는지는 m.from 으로 구분합니다. */
class HybridTransport {
  constructor(opts) {
    this.ch = opts.channel;
    this.selfId = opts.selfId;
    this.startedAt = now();
    this.lastSt = '';
    this.rx = {
      hello: 0,
      presence: 0,
      expr: 0,
      emoji: 0,
      msg: 0,
      voice: 0,
      at: 0
    };
    this.handlers = new Set();
    this.seen = new Set();
    this.onStatus = opts.onStatus || null;
    this.p2pState = 'idle';
    this.relayState = 'off';
    this.p2p = new PeerTransport({
      ...opts,
      onStatus: s => {
        this.p2pState = s;
        this._emit();
      }
    });
    this.pendingHello = null;
    this.relay = new RelayTransport({
      ...opts,
      peerId: null,
      onStatus: s => {
        this.relayState = s;
        if (s === 'relay') this._flushHello();
        this._emit();
      },
      onReceive: m => this._rx(m, 'relay')
    });
    this.p2p.onReceive(m => this._rx(m));
  }
  _emit() {
    const st = this.p2p.connected ? 'connected' : this.relay.ready ? 'relay' : this.p2pState === 'error' ? 'error' : this.p2pState === 'lost' ? 'lost' : 'ready';
    if (st === this.lastSt) return;
    this.lastSt = st;
    try {
      this.onStatus && this.onStatus(st);
    } catch (e) {}
  }
  _rx(m, via) {
    if (!m || m.ch !== this.ch) return;
    if (via === 'relay' && m.type === 'presence' && m.payload && m.payload.hello && this.p2p.connected) this._p2pStale();
    if (m.mid) {
      if (this.seen.has(m.mid)) return;
      this.seen.add(m.mid);
      if (this.seen.size > 600) {
        let n = 0;
        for (const v of this.seen) {
          this.seen.delete(v);
          if (++n > 300) break;
        }
      }
    }
    if (m.type === 'presence') markT('rxPresence');
    if (this.rx[m.type] != null) this.rx[m.type] += 1;
    this.rx.at = now();
    if (m.ts) this.rx.lat = now() - m.ts; // 보낸 쪽 시각 → 받은 시각 (중계 지연)
    this.handlers.forEach(h => {
      try {
        h(m);
      } catch (e) {}
    });
  }
  // P2P가 '열림'인데 상대 인사가 계속 중계로만 옴 → 그 사람 쪽 P2P는 이미 끊김(창 멈춤·다른 기기로 넘어감).
  _p2pStale() {
    const t = now();
    if (t - (this.p2p.openedAt || 0) < 3000) return;
    this.staleHellos = (this.staleHellos || []).filter(x => t - x < 6000);
    this.staleHellos.push(t);
    if (this.staleHellos.length < 2) return;
    this.staleHellos = [];
    this.p2p.reconnect();
  }
  reconnect() {
    this.p2p.reconnect();
  }
  get mode() {
    return this.p2p.connected ? 'p2p' : this.relay.ready ? 'relay' : 'none';
  }
  get connected() {
    return this.p2p.connected;
  }
  get myId() {
    return this.p2p.myId;
  }
  get connPeer() {
    return this.p2p.connPeer;
  }
  get connPeers() {
    return this.p2p.connPeers;
  }
  get dialing() {
    return null;
  }
  connect() {
    this.relay.connect().catch(() => {});
    return this.p2p.connect();
  }
  setTargets(list) {
    this.p2p.setTargets(list);
  }
  setPeer(id) {
    this.p2p.setPeer(id);
    this.relay.setPeer(this.ch.startsWith('r-') ? null : id);
  }
  dropPeer(id) {
    this.p2p.dropPeer(id);
    this.relay.setPeer(null);
  }
  onReceive(handler) {
    this.handlers.add(handler);
    return () => this.handlers.delete(handler);
  }
  /* 보내기: P2P가 '모든 사람에게' 열려 있으면 P2P만, 한 사람이라도 비어 있으면 그 사람 몫을 중계로도 보냅니다.
   *   (예전엔 한 명이라도 P2P가 열리면 중계를 아예 안 썼습니다 → 손님끼리 P2P가 안 열리는 망에서
   *    방장만 둘 다 보고 손님 둘은 서로 못 보는 일이 생겼습니다) */
  _send(type, payload, to) {
    const anyConn = this.p2p.connected;
    const hole = this.p2p.missing(to); // 붙지 못한 사람이 있는지
    const mid = rid(10); // 같은 소식을 P2P·중계로 함께 보내도 한 번만 알아듣게
    let sent = false;
    if (anyConn) sent = this.p2p._send(type, payload, to, null, mid);
    if (anyConn && !hole) return sent;
    const hello = type === 'presence' && payload && payload.hello;
    if (!this.relay.ready) {
      if (hello) this.pendingHello = payload;
      return sent;
    }
    if (!anyConn && (type === 'expr' || type === 'voice') && now() - this.startedAt < RELAY_GRACE) return sent;
    return this.relay._send(type, payload, mid) || sent;
  }
  _flushHello() {
    const p = this.pendingHello;
    if (!p || this.p2p.connected) return;
    this.pendingHello = null;
    this.relay._send('presence', p);
  }
  send(type, payload, to) {
    return this._send(type, payload, to);
  }
  sendExpression(expr, to) {
    return this._send('expr', packExpr(expr), to);
  }
  sendEmoji(emoji) {
    return this._send('emoji', {
      emoji
    });
  }
  sendMessage(text) {
    return this._send('msg', {
      text
    });
  }
  sendPresence(p) {
    return this._send('presence', p);
  }
  sendVoiceLevel(level) {
    return this._send('voice', {
      level: Math.round(level * 100) / 100
    });
  }
  setMic(stream) {
    this.p2p.setMic(stream);
  }
  disconnect() {
    try {
      if (!this.p2p.connected && this.relay.ready) this.relay._send('bye', {});
    } catch (e) {}
    try {
      this.relay.disconnect();
    } catch (e) {}
    try {
      this.p2p.disconnect();
    } catch (e) {}
    this.handlers.clear();
  }
}
function createTransport(opts) {
  return new HybridTransport(opts);
}

/* ════════════════════════════════════════════════════════════════
 * 5. 시뮬레이션 엔진 (카메라가 없을 때 + 테스트 버튼)
 * ════════════════════════════════════════════════════════════════ */
const PULSES = {
  blink: {
    a: 55,
    h: 70,
    r: 95,
    vals: {
      blinkL: 1,
      blinkR: 1
    }
  },
  smile: {
    a: 260,
    h: 1700,
    r: 520,
    vals: {
      smile: 1,
      squint: .78,
      browUp: .12
    }
  },
  jaw: {
    a: 170,
    h: 1400,
    r: 380,
    vals: {
      jaw: .95,
      browUp: .6
    }
  },
  tongue: {
    a: 190,
    h: 1500,
    r: 420,
    vals: {
      tongue: 1
    }
  },
  wink: {
    a: 150,
    h: 1100,
    r: 360,
    vals: {
      blinkL: 1,
      winkL: 1
    },
    low: {
      blinkR: 0,
      squint: .15,
      winkR: 0
    }
  },
  frown: {
    a: 260,
    h: 1600,
    r: 520,
    vals: {
      frown: 1,
      squint: .22
    }
  },
  tilt: {
    a: 420,
    h: 1500,
    r: 650,
    vals: {}
  }
};
function envelope(dt, a, h, r) {
  let x;
  if (dt < 0) return 0;
  if (dt < a) x = dt / a;else if (dt < a + h) x = 1;else if (dt < a + h + r) x = 1 - (dt - a - h) / r;else return 0;
  return x * x * (3 - 2 * x);
}
class SimEngine {
  constructor() {
    const t = performance.now();
    this.pulses = [];
    this.auto = true;
    this.tiltSide = -1;
    this.nextBlink = t + 1400;
    this.nextMood = t + 3500;
  }
  push(kind, t, scale = 1, timing) {
    const P = PULSES[kind];
    if (!P) return;
    let vals = P.vals;
    if (kind === 'tilt') {
      this.tiltSide *= -1;
      vals = {
        tilt: 17 * this.tiltSide,
        lookX: -.25 * this.tiltSide
      };
    }
    const v = {};
    for (const k in vals) v[k] = vals[k] * scale;
    const low = P.low ? {
      ...P.low
    } : null; // 낮춰야 하는 값(예: 윙크할 때 반대쪽 눈은 뜨게)
    this.pulses.push({
      start: t,
      a: P.a,
      h: P.h,
      r: P.r,
      ...(timing || {}),
      vals: v,
      low
    });
  }
  trigger(kind) {
    this.push(kind, performance.now());
  }
  _auto(t) {
    if (t >= this.nextBlink) {
      this.push('blink', t);
      if (Math.random() < .18) this.push('blink', t + 260);
      this.nextBlink = t + 2200 + Math.random() * 3800;
    }
    if (t >= this.nextMood) {
      const r = Math.random();
      if (r < .36) this.push('smile', t, .55 + Math.random() * .45, {
        h: 900 + Math.random() * 1800
      });else if (r < .54) {
        const n = 3 + (Math.random() * 3 | 0);
        for (let i = 0; i < n; i++) this.pulses.push({
          start: t + i * 230,
          a: 80,
          h: 40,
          r: 110,
          vals: {
            jaw: .2 + Math.random() * .25
          }
        });
      } else if (r < .66) this.pulses.push({
        start: t,
        a: 200,
        h: 700,
        r: 400,
        vals: {
          browUp: .75
        }
      });else if (r < .78) this.push('tilt', t, .7);else if (r < .86) this.push('frown', t, .55, {
        h: 900
      });
      this.nextMood = t + 5000 + Math.random() * 7000;
    }
  }
  sample(t, base) {
    const out = {
      ...NEUTRAL
    };
    if (base) Object.assign(out, base);else if (this.auto) {
      this._auto(t);
      out.tilt = Math.sin(t / 3100) * 3 + Math.sin(t / 5300 + 1) * 2;
      out.lookX = Math.sin(t / 4100) * .3 + Math.sin(t / 1700) * .08;
      out.lookY = Math.sin(t / 3700 + 2) * .18;
      out.smile = .1;
    }
    let tiltAdd = 0,
      lookAdd = 0;
    this.pulses = this.pulses.filter(p => t < p.start + p.a + p.h + p.r);
    for (const p of this.pulses) {
      const k = envelope(t - p.start, p.a, p.h, p.r);
      if (k <= 0) continue;
      for (const key in p.vals) {
        const v = p.vals[key] * k;
        if (key === 'tilt') tiltAdd += v;else if (key === 'lookX') lookAdd += v;else out[key] = Math.max(out[key], v);
      }
      if (p.low) for (const key in p.low) out[key] = Math.min(out[key] == null ? 0 : out[key], p.low[key]);
    }
    out.tilt += tiltAdd;
    out.lookX = clamp(out.lookX + lookAdd, -1, 1);
    if (out.frown > .05) out.smile *= 1 - out.frown;
    return out;
  }
}

/* ════════════════════════════════════════════════════════════════
 * 6. 카메라 + MediaPipe Face Landmarker (영상은 화면에 절대 그리지 않음)
 * ════════════════════════════════════════════════════════════════ */
/* ── 표정 감도 (몰래 조금만 움직여도 바로 보이게) ──
 * MediaPipe 점수는 작은 움직임에서 0.1~0.3에 머뭅니다(얼굴이 화면에서 작을수록 더).
 *  1) 문턱(remap lo/hi)을 낮춰 작은 변화도 값이 서게 하고
 *  2) 0.03 이하의 저역 잡음은 0으로 눌러 떨림 없이
 *  3) 남은 값을 √에 가깝게 증폭해, 표정이 처음 움직이는 순간부터 캐릭터가 따라오게 합니다. */
const FEEL_FLOOR = .03;
const feel = (v, p = .72) => {
  const x = clamp((clamp(v) - FEEL_FLOOR) / (1 - FEEL_FLOOR));
  return x <= 0 ? 0 : Math.pow(x, p);
};
// 기기 프레임마다의 평활(0..1). 예전 .5/.85보다 조금 빠르게 — 떨림은 잡고 반응은 앞당김
// (눈 blink/wink 는 여기서 평활하지 않습니다 — EyeGate 가 감길 땐 즉시·뜰 땐 부드럽게 한 번만 다듬음)
const EXPR_SMOOTH = {
  blink: .7,
  expr: .62,
  tilt: .3,
  look: .45
};
const EYE_KEYS = new Set(['blinkL', 'blinkR', 'winkL', 'winkR']);
const smoothRate = k => k === 'blinkL' || k === 'blinkR' ? EXPR_SMOOTH.blink : k === 'tilt' ? EXPR_SMOOTH.tilt : k === 'lookX' || k === 'lookY' ? EXPR_SMOOTH.look : EXPR_SMOOTH.expr;
function exprFromFace(b, lm, v) {
  const avg = (x, y) => ((b[x] || 0) + (b[y] || 0)) / 2;
  const W = v && v.videoWidth || 320,
    H = v && v.videoHeight || 240;
  let roll = 0,
    yaw = 0;
  if (lm && lm[33] && lm[263] && lm[1] && lm[234] && lm[454]) {
    // 고개 기울기·좌우: 양 눈꼬리·얼굴 폭 기준 (거울처럼 부호 반전)
    const p1 = lm[33],
      p2 = lm[263],
      nose = lm[1],
      cl = lm[234],
      cr = lm[454];
    roll = Math.atan2((p2.y - p1.y) * H, (p2.x - p1.x) * W) * 180 / Math.PI;
    const faceW = Math.abs(cr.x - cl.x) || 1;
    yaw = (nose.x - (cl.x + cr.x) / 2) / faceW;
  }
  const smile = feel(remap(avg('mouthSmileLeft', 'mouthSmileRight'), .04, .42));
  /* ── 메롱(혀 내밀기) ──
   * MediaPipe의 tongueOut 점수는 진짜 혀를 내밀어도 0에 가깝습니다(학습 데이터에 혀가 거의 없음).
   *  그래서 혀가 아랫입술을 밀어 내릴 때 나타나는 모양을 씁니다:
   *   · 아래 입술이 내려가는데(mouthLowerDown ↑)
   *   · 입꼬리(mouthSmile)·위 입술(mouthUpperUp)·턱(jawOpen)은 크게 안 열림 — 활짝 웃거나 크게 벌린 입과 구분
   *  실제 측정: 혀를 내민 얼굴 lowerDown .83~.89 / smile .10 / upperUp .25,
   *             말하는 얼굴 lowerDown .85 / smile .50~.79 / upperUp .55~.79.
   *  ▶ '살짝만' 내밀어도 나오게: 아랫입술이 조금만 내려가도(lowerDown ≈.35~.45) 크게 서도록 문턱을
   *    .30~.80 → .14~.55 로 낮추고, 웃음·윗입술·턱의 억제는 약하게(크게 벌린 입만 걸러지게) 했습니다. */
  const lowerDown = avg('mouthLowerDownLeft', 'mouthLowerDownRight');
  const upperUp = avg('mouthUpperUpLeft', 'mouthUpperUpRight');
  const jawRaw = b.jawOpen || 0;
  const smileRaw = avg('mouthSmileLeft', 'mouthSmileRight');
  /* 2026-12-02 실사진 실측(동아시아 얼굴 5장)으로 다시 맞췄습니다. 예전 식은
   *   · 입꼬리 억제(1-.8·smile) — 웃으면서 메롱하면 smile .8 이라 값이 1/5로 깎이고
   *   · 턱 억제(1-1.5·jaw) — 살짝 내밀면 턱이 .1~.2 열려 또 깎여서
   *   '혀 뿌리까지 내밀어야' 겨우 .3 이 나왔습니다(그리는 문턱 .08).
   * 실측: 혀를 내민 얼굴 lowerDown .46~.80 · jaw .06~.40 / 이 보이며 웃는 입 lowerDown .12~.26 · jaw ~0
   *       / 말하는·웃는 입 lowerDown .37~.46 인데 jaw ~0 이거나 입이 크게 벌어짐.
   *  → 아랫입술이 내려갔고(lowerDown ≥ .16) 입이 조금이라도 열렸으면(jaw ≥ .03 또는 lowerDown ≥ .48)
   *    웃음·윗입술과 무관하게 인정하고, 하품처럼 크게 벌린 입(jaw ≥ .45)만 뺍니다.
   *    아랫입술만 내려가고 입이 안 벌어진 '이 보이며 웃는 입'(lowerDown .37~.46 · jaw 0)은 혀로 보지 않습니다. */
  const lipDrop = clamp((lowerDown - .12) / .30); // .26 → .47 · .30 → .60 · .45 → 1
  const mouthOpen = Math.max(clamp((jawRaw - .015) / .09), clamp((lowerDown - .46) / .25));
  const tongue = clamp(Math.max(feel(remap(b.tongueOut, .03, .30), .7), Math.min(lipDrop, mouthOpen * 1.25) * clamp(1 - 2.2 * clamp((jawRaw - .38) / .22)) * 1.25));
  /* ── 눈: 여기서는 '감긴 정도'만 ──
   * 윙크(한쪽만)는 한 프레임만 보고 정할 수 없어(EAR 기준선·히스테리시스·래치가 필요) 상태를 가진 EyeGate 가 정합니다. */
  /* 문턱을 .17~.46 → .18~.52 로 조금 올렸습니다: 320×240 앞 카메라에서는 뜬 눈도 .2~.3 으로 찍혀
   * 예전 문턱이면 반쯤 감긴 눈으로 그렸습니다. 감은 눈(.5 이상)은 그대로 1 이 됩니다. */
  const blinkL = feel(remap(b.eyeBlinkLeft, .18, .52), .85);
  const blinkR = feel(remap(b.eyeBlinkRight, .18, .52), .85);
  return {
    blinkL,
    blinkR,
    smile,
    squint: clamp(Math.max(feel(remap(avg('cheekSquintLeft', 'cheekSquintRight'), .03, .32)), feel(remap(avg('eyeSquintLeft', 'eyeSquintRight'), .2, .58)) * .9, smile * .55)),
    jaw: feel(remap(b.jawOpen, .04, .34)),
    frown: clamp(Math.max(feel(remap(avg('browDownLeft', 'browDownRight'), .07, .36), .8), feel(remap(avg('mouthFrownLeft', 'mouthFrownRight'), .04, .30), .8) * .75)),
    browUp: clamp(Math.max(feel(remap(b.browInnerUp, .06, .40), .8), feel(remap(avg('browOuterUpLeft', 'browOuterUpRight'), .06, .40), .8))),
    tilt: clamp(-roll, -30, 30),
    lookX: clamp(-yaw * 3.2, -1, 1),
    lookY: clamp((avg('eyeLookDownLeft', 'eyeLookDownRight') - avg('eyeLookUpLeft', 'eyeLookUpRight')) * 1.5, -1, 1),
    tongue
  };
}
// 진단용: 합성 블렌드셰이프 점수로 표정 값을 그대로 볼 수 있게 (검증 스크립트가 사용)
if (typeof window !== 'undefined') {
  window.__lfExprProbe = b => exprFromFace(b || {}, null, null);
  window.__lfExprChange = exprChange;
  window.__lfGeom = e => faceGeom({
    ...NEUTRAL,
    ...(e || {})
  }, performance.now());
}

/* ── 기준선(사람마다 다른 '쉬는 얼굴') ──
 * 사람마다 쉬는 얼굴의 점수가 다릅니다(입꼬리가 올라간 얼굴은 mouthSmile 0.2에서 시작).
 * 처음 몇 초의 쉬는 값을 기준선으로 잡고, **거기서 달라진 만큼**만 표정으로 씁니다.
 *  → 쉬는 얼굴은 0, 몰래 조금만 움직여도 크게 반응. 기준선은 내려갈 때만 빨리 따라가고
 *    올라갈 때는 아주 느리게(지속되는 미소가 서서히 사라지지 않게). */
const BASE_KEYS = ['smile', 'squint', 'jaw', 'frown', 'browUp'];
const BASE_DEAD = .05; // 기준선 위 이 정도는 떨림으로 봄
function exprChange(abs, base) {
  const out = {};
  for (const k of BASE_KEYS) {
    const b = base[k] || 0;
    const room = Math.max(.22, .70 * (1 - b)); // 남은 여유가 적으면 더 예민하게
    out[k] = Math.pow(clamp((abs[k] - b - BASE_DEAD) / room), .85);
  }
  return out;
}

/* ── 눈: 깜빡임·윙크 판정 (상태를 가짐) ──
 * 문제(2026-12-02 실사진·실기기 실측): 320×240 앞 카메라에서는 눈 폭이 6~9px 밖에 안 되는데,
 *   · MediaPipe eyeBlink 는 동아시아 눈매(무쌍·애굣살)에서 윙크인데도 양눈이 .50~.53 으로 같이 올라오고
 *   · 예전 규칙은 min(eyeBlink) ≥ .48 이면 곧바로 '양눈 감김'으로 넘겨 윙크가 눈 감김으로 보였으며
 *   · EAR 은 눈 폭이 7px 미만이면 통째로 버려서(earW=0) 정작 구분에 필요한 신호가 꺼져 있었습니다.
 * 해법:
 *   ① EAR 은 눈 크기와 무관한 비율 — 눈 폭 2.5px 부터 신뢰도를 올려 작게 찍혀도 씁니다
 *   ② 두 눈의 '감긴 정도' 차이(우세)로 윙크를 정하고, 블렌드셰이프는 보조로만
 *   ③ '양눈 감김(깜빡임)'은 두 눈이 **비슷하게** 감겼을 때만 — 한쪽이 뚜렷이 더 감겼으면 윙크
 *   ④ 확정 전에도 우세가 뚜렷하면 반대 눈을 뜨게 그려, 깜빡임처럼 보이지 않게
 *   ⑤ 들어갈 땐 문턱 + 두 번 연속, 나올 땐 낮은 문턱(히스테리시스), 걸리면 최소 300ms 유지(래치)
 * 출력의 winkL/winkR 은 확정 신호라 받는 쪽이 다시 추측하지 않습니다. */
const EAR_EYES = {
  a: [33, 160, 158, 133, 153, 144],
  // 33쪽 눈 (영상 왼쪽 = 본인 오른눈)  [바깥, 위1, 위2, 안, 아래2, 아래1]
  b: [362, 385, 387, 263, 373, 380] // 263쪽 눈 (영상 오른쪽 = 본인 왼눈)
};
const WINK_ON = .46,
  WINK_OFF = .2,
  WINK_HOLD = 300;
const EAR_OPEN_FLOOR = .1; // 뜬 눈 기준이 이보다 낮아지지 않게 (작은 눈·잡음)
function eyeEAR(lm, idx, W, H) {
  for (const i of idx) if (!lm[i]) return null;
  const d = (i, j) => Math.hypot((lm[i].x - lm[j].x) * W, (lm[i].y - lm[j].y) * H);
  const w = d(idx[0], idx[3]);
  if (!(w > 0)) return null;
  return {
    ear: (d(idx[1], idx[5]) + d(idx[2], idx[4])) / (2 * w),
    w
  };
}
class EyeGate {
  constructor() {
    this.reset();
  }
  reset() {
    this.t = 0;
    this.openA = 0;
    this.openB = 0;
    this.dBase = 0;
    /* 블렌드셰이프 Left 가 어느 눈 랜드마크와 짝인지: + 면 263쪽(본인 왼눈). 지금 화면이 거울(본인 왼눈 = 화면 왼쪽)이라
     * 이쪽을 기본으로 두고, 둘이 함께 뚜렷한 윙크가 나올 때마다 한 표씩 확인해 반대면 스스로 뒤집습니다. */
    this.vote = 2;
    this.cSide = 0;
    this.cN = 0;
    this.side = 0;
    this.onAt = 0;
    this.shutAt = 0;
    this.oL = 0;
    this.oR = 0;
    this.dbg = null;
  }
  step(b, lm, v, base, t) {
    const dt = this.t ? Math.min(.25, (t - this.t) / 1000) : .05;
    this.t = t;
    const eL = b.eyeBlinkLeft || 0,
      eR = b.eyeBlinkRight || 0;
    const smile = ((b.mouthSmileLeft || 0) + (b.mouthSmileRight || 0)) / 2;
    const W = v && v.videoWidth || 320,
      H = v && v.videoHeight || 240;
    const A = lm ? eyeEAR(lm, EAR_EYES.a, W, H) : null,
      B = lm ? eyeEAR(lm, EAR_EYES.b, W, H) : null;
    // ① EAR — 눈마다 '뜬 눈' 기준. 위로는 빨리(0.3초), 아래로는 아주 천천히(~25초) 따라감
    let cA = null,
      cB = null,
      earW = 0;
    if (A && B) {
      /* 뜬 눈 기준선: 올라갈 땐 0.3초, 내려갈 땐 8초. 윙크(1~3초)로는 잘 안 깎이고,
       * 조명·각도가 바뀌거나 앱을 켤 때 눈이 반쯤 감겨 있었으면 8초 안에 제자리를 찾습니다.
       * 두 눈이 1.5초 넘게 같이 '감김'으로 보이면(깜빡임은 0.4초를 넘지 않음) 기준선을 더 빨리 내립니다. */
      const up = Math.min(1, dt * 3);
      let down = Math.min(1, dt * .12);
      if (this.shutAt && t - this.shutAt > 1500) down = Math.min(1, dt * .5);
      this.openA = this.openA ? Math.max(EAR_OPEN_FLOOR, this.openA + (A.ear - this.openA) * (A.ear > this.openA ? up : down)) : Math.max(EAR_OPEN_FLOOR, A.ear);
      this.openB = this.openB ? Math.max(EAR_OPEN_FLOOR, this.openB + (B.ear - this.openB) * (B.ear > this.openB ? up : down)) : Math.max(EAR_OPEN_FLOOR, B.ear);
      cA = clamp((this.openA - A.ear) / (this.openA * .5));
      cB = clamp((this.openB - B.ear) / (this.openB * .5));
      /* 고개를 돌리면 한쪽 눈이 납작해 보여 EAR 이 틀어집니다 → 그만큼 덜 믿습니다.
       * 눈 폭은 2.5px 부터 믿고 8px 이상이면 온전히 — 320×240 에서 눈이 6~9px 로 찍혀도 씁니다. */
      const yaw = Math.abs(base.lookX || 0) / 3.2;
      earW = clamp((Math.min(A.w, B.w) - 2.5) / 5.5) * clamp(1 - (yaw - .05) * 5);
    }
    // ② 블렌드셰이프 좌우 차이 — 쉬는 얼굴의 버릇은 두 눈이 다 떠 있을 때만 학습(윙크를 먹지 않게)
    const diff = eL - eR;
    const calm = cA == null ? Math.max(eL, eR) < .3 : Math.max(cA, cB) < .35;
    if (!this.side && calm) this.dBase += (clamp(diff, -.18, .18) - this.dBase) * Math.min(1, dt * .5);
    const a = diff - this.dBase;
    const bsN = Math.sign(a) * clamp((Math.abs(a) - .04) / .10);
    // 짝 맞추기(블렌드셰이프 Left/Right ↔ 랜드마크 눈) — 뚜렷한 윙크가 나올 때마다 확인
    if (earW > .3 && cA != null && Math.abs(a) > .06 && Math.abs(cA - cB) > .3) this.vote = clamp(this.vote + Math.sign(a) * Math.sign(cB - cA), -6, 6);
    const cL = cA == null ? null : this.vote >= 0 ? cB : cA;
    const cR = cA == null ? null : this.vote >= 0 ? cA : cB;
    // ③ 윙크 후보 — EAR 우세가 먼저, 블렌드셰이프는 들어올릴 때만
    const mE = cL == null ? 0 : Math.max(cL, cR),
      nE = cL == null ? 0 : Math.min(cL, cR),
      dE = mE - nE;
    const earSide = cL == null ? 0 : cL - cR > .08 ? 1 : cR - cL > .08 ? -1 : 0;
    const bsSide = a > .02 ? 1 : a < -.02 ? -1 : 0;
    const bsSc = Math.abs(bsN);
    let side = 0,
      sc = 0;
    if (earW >= .22 && mE >= .45 && dE >= .26) {
      side = earSide || bsSide;
      sc = Math.max(clamp(dE / .55), bsSc * .9);
    } else if (bsSc >= .5 && Math.max(eL, eR) >= .26 && Math.abs(a) >= .055) {
      side = bsSide;
      sc = bsSc;
    }
    // ④ '양눈 감김(깜빡임)'은 두 눈이 비슷하게 감겼을 때만 — 한쪽만 감겼으면 윙크 신호를 살립니다
    const eMin = Math.min(eL, eR);
    const earBoth = earW >= .3 && nE >= .55 && dE <= .22;
    const bsBoth = eMin >= .52 && Math.abs(a) <= .08;
    const bothShut = earBoth && !side || bsBoth && !(earW >= .25 && dE >= .3);
    if (bothShut) {
      if (!this.shutAt) this.shutAt = t;
    } else this.shutAt = 0;
    // ⑤ 히스테리시스 + 래치
    if (this.side) {
      const k = this.side,
        eK = k > 0 ? eL : eR,
        cK = k > 0 ? cL : cR;
      const sK = side === k ? sc : 0;
      const shut = eK >= .18 || earW >= .25 && cK != null && cK >= .35;
      if (bothShut) this.side = 0; // 두 눈 다 감음 = 깜빡임
      else if (t - this.onAt >= WINK_HOLD && (sK < WINK_OFF || !shut)) this.side = 0; // 300ms 지난 뒤에만 풀림
      this.cSide = 0;
      this.cN = 0;
    } else {
      const eC = side > 0 ? eL : eR,
        cC = side > 0 ? cL : cR;
      const closedOk = eC >= .22 || earW >= .25 && cC != null && cC >= .4;
      const on = WINK_ON + .16 * clamp(smile * 1.4); // 웃을수록 조금 엄격하게
      if (side && sc >= on && closedOk && !bothShut) {
        if (side === this.cSide) this.cN += 1;else {
          this.cSide = side;
          this.cN = 1;
        }
        if (this.cN >= 2) {
          this.side = side;
          this.onAt = t;
          this.cN = 0;
          this.cSide = 0;
        }
      } else {
        this.cSide = 0;
        this.cN = 0;
      }
    }
    // 깜빡임 값: 감길 땐 바로, 뜰 땐 부드럽게 (예전: .3/.7/.62 세 번 평활 → 이 한 번 + 그리는 쪽 한 번)
    let tL = base.blinkL || 0,
      tR = base.blinkR || 0;
    if (this.side > 0) {
      tL = 1;
      tR = Math.min(tR, .12);
    } else if (this.side < 0) {
      tR = 1;
      tL = Math.min(tL, .12);
    } else if (side && sc >= .3 && !bothShut) {
      /* 확정 전이라도 한쪽이 뚜렷하게 우세하면(윙크 들어가는 중) 반대 눈을 뜨게 그립니다.
       * 예전엔 좌우 차이를 .28 로만 제한해서, 양눈 점수가 .5/.5 에서 갈릴 때 두 눈 다 감긴 얼굴이 나왔습니다. */
      const k = clamp((sc - .3) / .25);
      if (side > 0) {
        tL = Math.max(tL, .55 + .45 * k);
        tR = Math.min(tR, .45 - .33 * k);
      } else {
        tR = Math.max(tR, .55 + .45 * k);
        tL = Math.min(tL, .45 - .33 * k);
      }
    } else if (tL - tR > .3) tL = tR + .3;else if (tR - tL > .3) tR = tL + .3;
    this.oL = tL >= this.oL ? tL : this.oL + (tL - this.oL) * .6;
    this.oR = tR >= this.oR ? tR : this.oR + (tR - this.oR) * .6;
    const r2 = x => x == null ? null : Math.round(x * 100) / 100;
    this.dbg = {
      s: r2(sc * (side || 0)),
      bs: r2(bsN),
      ear: r2(dE),
      earW: r2(earW),
      cL: r2(cL),
      cR: r2(cR),
      mE: r2(mE),
      nE: r2(nE),
      side: this.side,
      cand: side,
      both: bothShut ? 1 : 0,
      vote: this.vote,
      dBase: r2(this.dBase)
    };
    return {
      blinkL: this.oL,
      blinkR: this.oR,
      winkL: this.side > 0 ? 1 : 0,
      winkR: this.side < 0 ? 1 : 0
    };
  }
}

/* ── 손 21점 → 손동작 이름 ──
 * 0 손목 · 1~4 엄지 · 5~8 검지 · 9~12 가운데 · 13~16 약지 · 17~20 새끼
 * 손 크기(손목~가운데 손가락 뿌리)로 거리를 나눠 쓰므로 손이 카메라에서 멀어도 같은 판정이 됩니다. */
function handGesture(lm) {
  if (!lm || lm.length < 21) return null;
  const P = i => lm[i];
  const D = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
  const wrist = P(0);
  const scale = D(P(0), P(9));
  if (!(scale > 0.018)) return null; // 너무 멀리 있는 손은 무시
  const ext = (tip, pip) => D(wrist, P(tip)) > D(wrist, P(pip)) * 1.15; // 손목에서 더 멀면 편 것
  const index = ext(8, 6),
    middle = ext(12, 10),
    ring = ext(16, 14),
    pinky = ext(20, 18);
  const thumbOut = D(P(4), P(17)) > D(P(5), P(17)) * 1.3; // 엄지가 주먹 밖으로 나와 있음
  const pinched = D(P(4), P(8)) < scale * 0.42; // 엄지·검지 끝이 붙음 = 손하트
  if (pinched && !middle && !ring && !pinky) return 'heart';
  if (index && middle && ring && pinky) return 'palm'; // 다 펴면 손바닥
  if (index && middle && !ring && !pinky) return 'v';
  if (thumbOut && !index && !middle && !ring && !pinky) return 'thumb';
  return null;
}
// 진단·검증용 (합성 랜드마크로 판정을 그대로 볼 수 있게)
if (typeof window !== 'undefined') window.__lfHand = handGesture;

/* ════════════════════════════════════════════════════════════════
 * 6-1. 추론 워커 — 손(기본)·얼굴(?faceworker) 추론을 메인 스레드 밖에서
 *   · 메인 스레드는 영상 한 장을 createImageBitmap 으로 떠서 넘기기만 합니다(전송 = 소유권 이전, 복사 없음).
 *   · 워커 안은 CPU(XNNPACK) 우선: 페이지 그리기와 GPU 를 두고 다투지 않고, GPU 결과를 기다리는 동기 대기도 없음.
 *   · 한 번에 한 장만 보냄(앞 장이 안 끝났으면 이번 장은 건너뜀) → 밀린 일이 쌓이지 않습니다.
 *   · 모듈 워커 → 안 되면 일반 워커 → 그래도 안 되면 지금까지의 메인 스레드 경로로 돌아갑니다.
 *   · tasks-vision 1.1.1 은 모듈 워커용 wasm 로더(vision_wasm_module_internal.js)를 따로 둡니다
 *     → 워커가 스스로 모듈인지 확인해 forVisionTasks(wasm, true/false) 를 고릅니다.
 * ════════════════════════════════════════════════════════════════ */
const VISION_WORKER_SRC = `'use strict';
var MOD = false;
try { importScripts(); } catch (e) { MOD = true; }
var mp = null, files = null, tasks = {}, lastTs = {};
function msg(e) { return String((e && (e.message || e.name)) || e).slice(0, 240); }
async function ensure(o) {
  if (files) return;
  if (!mp) {
    var last = null;
    for (var i = 0; i < o.esm.length && !mp; i++) {
      try { var m = await import(o.esm[i]); mp = m && m.FilesetResolver ? m : (m && m.default && m.default.FilesetResolver ? m.default : null); }
      catch (e) { last = e; }
    }
    if (!mp) throw last || new Error('vision bundle not found');
  }
  files = await mp.FilesetResolver.forVisionTasks(o.wasm, MOD);
}
async function load(o) {
  if (tasks[o.task]) return tasks[o.task].delegate;
  await ensure(o);
  var Cls = o.task === 'face' ? mp.FaceLandmarker : mp.HandLandmarker, last = null;
  for (var i = 0; i < o.delegates.length; i++) {
    try {
      // 모듈 워커: wasm 로더는 import() 라 한 번만 실행되는데, MediaPipe 는 작업 하나를 만든 뒤 self.ModuleFactory 를 지웁니다
      //  → 두 번째 작업(얼굴+손)부터 'ModuleFactory not set' 이 나므로, 캐시된 모듈의 default 로 다시 채워 둡니다
      if (MOD && !self.ModuleFactory) { try { var lf = await import(files.wasmLoaderPath); if (lf && lf.default) self.ModuleFactory = lf.default; } catch (e) {} }
      var opt =Object.assign({ baseOptions: { modelAssetPath: o.model, delegate: o.delegates[i] }, runningMode: 'VIDEO', canvas: new OffscreenCanvas(1, 1) }, o.options || {});
      tasks[o.task] = { lm: await Cls.createFromOptions(files, opt), delegate: o.delegates[i] };
      lastTs[o.task] = 0;
      return o.delegates[i];
    } catch (e) { last = e; }
  }
  throw last || new Error('create failed');
}
function stamp(k, t) { var v = Math.max(t, (lastTs[k] || 0) + 1); lastTs[k] = v; return v; }
var probeCv = null;
function probeMax(b) {
  try {
    if (!probeCv) probeCv = new OffscreenCanvas(16, 12);
    var g = probeCv.getContext('2d', { willReadFrequently: true });
    g.clearRect(0, 0, 16, 12);
    g.drawImage(b, 0, 0, 16, 12);
    var d = g.getImageData(0, 0, 16, 12).data, mx = 0;
    for (var i = 0; i < d.length; i += 4) { var s = d[i] + d[i + 1] + d[i + 2]; if (s > mx) mx = s; }
    return mx;
  } catch (e) { return -1; }
}
function frame(m) {
  var out = { type: 'result', id: m.id }, b = m.bitmap;
  try {
    if (m.probe) { out.max = probeMax(b); out.blank = out.max >= 0 && out.max < 24; }
    if (m.face && tasks.face) {
      var f0 = performance.now(), r = tasks.face.lm.detectForVideo(b, stamp('face', m.t));
      out.faceMs = performance.now() - f0;
      var L = r && r.faceLandmarks && r.faceLandmarks[0], C = r && r.faceBlendshapes && r.faceBlendshapes[0];
      out.face = L && C ? {
        lm: L.map(function (p) { return { x: p.x, y: p.y, z: p.z }; }),
        cats: C.categories.map(function (c) { return { categoryName: c.categoryName, score: c.score }; }),
      } : null;
    }
    if (m.hand && tasks.hand) {
      var h0 = performance.now(), rh = tasks.hand.lm.detectForVideo(b, stamp('hand', m.t));
      out.handMs = performance.now() - h0;
      out.hand = ((rh && rh.landmarks) || []).map(function (h) { return h.map(function (p) { return { x: p.x, y: p.y, z: p.z }; }); });
    }
  } catch (e) { out.error = msg(e); }
  try { if (b) b.close(); } catch (e) {}
  return out;
}
self.onmessage = function (ev) {
  var m = ev.data || {};
  if (m.type === 'frame') { postMessage(frame(m)); return; }
  if (m.type === 'load') {
    load(m).then(function (d) { postMessage({ type: 'loaded', id: m.id, ok: true, delegate: d, mod: MOD }); },
      function (e) { postMessage({ type: 'loaded', id: m.id, ok: false, error: msg(e), mod: MOD }); });
    return;
  }
  if (m.type === 'close') { for (var k in tasks) { try { tasks[k].lm.close(); } catch (e) {} } tasks = {}; self.close(); }
};
postMessage({ type: 'hello', mod: MOD });
`;
// ?noworker = 예전처럼 전부 메인 스레드(비교 측정용) · ?faceworker = 얼굴도 워커로(실험)
// ?noblank = 빈 화면 판정을 꺼서 워커를 강제(측정 전용 — 까만 프레임이면 손동작이 조용히 안 됨)
const VISION_FLAGS = (() => {
  try {
    const q = location.search || '';
    return {
      noWorker: /[?&]noworker\b/.test(q),
      noBlank: /[?&]noblank\b/.test(q),
      faceWorker: /[?&]faceworker\b/.test(q) || store.get('lf.v2.faceWorker') === true
    };
  } catch (e) {
    return {
      noWorker: false,
      noBlank: false,
      faceWorker: false
    };
  }
})();
let VW_BROKEN = ''; // 이 페이지에서 워커가 안 된 이유 — 한 번 실패하면 다시 시도하지 않고 메인 스레드로
const absUrl = u => {
  try {
    return new URL(u, location.href).href;
  } catch (e) {
    return u;
  }
};
/* 워커는 blob: 주소라 상대 주소를 못 풉니다 → 전부 절대 주소로. ESM 번들 주소는
 *  ① index.html 의 __LF_MP.esm(있으면) ② MP.load 코드 안의 import 주소 ③ wasm 폴더 옆 vision_bundle.mjs 순으로 시도 */
function mpWorkerOpts(MP, task) {
  const wasm = absUrl(MP.wasm || '').replace(/\/+$/, '');
  const esm = [];
  const add = u => {
    if (typeof u === 'string' && u && esm.indexOf(absUrl(u)) < 0) esm.push(absUrl(u));
  };
  add(MP.esm);
  add(MP.bundle);
  try {
    const m = String(MP.load).match(/['"`]((?:https?:)?\/\/[^'"`\s]+?\.m?js)['"`]/);
    if (m) add(m[1]);
  } catch (e) {}
  add(wasm.replace(/\/wasm$/, '') + '/vision_bundle.mjs');
  const common = {
    esm,
    wasm,
    delegates: ['CPU', 'GPU']
  };
  return task === 'face' ? {
    ...common,
    model: absUrl(MP.model),
    options: {
      numFaces: 1,
      outputFaceBlendshapes: true
    }
  } : {
    ...common,
    model: absUrl(MP.handModel || HAND_MODEL),
    options: {
      numHands: 2,
      minHandDetectionConfidence: .5,
      minHandPresenceConfidence: .5,
      minTrackingConfidence: .5
    }
  };
}
class VisionWorker {
  static ok() {
    try {
      return typeof Worker === 'function' && typeof createImageBitmap === 'function' && typeof OffscreenCanvas === 'function' && typeof Blob === 'function' && !!(window.URL && URL.createObjectURL);
    } catch (e) {
      return false;
    }
  }
  constructor() {
    this.w = null;
    this.mode = '';
    this.seq = 0;
    this.wait = new Map();
    this.loaded = 0;
    this.opening = null;
    this.why = '';
  }
  _spawn(mode) {
    const url = URL.createObjectURL(new Blob([VISION_WORKER_SRC], {
      type: 'text/javascript'
    }));
    let w;
    try {
      w = mode === 'module' ? new Worker(url, {
        type: 'module',
        name: 'lf-vision'
      }) : new Worker(url, {
        name: 'lf-vision'
      });
    } catch (e) {
      URL.revokeObjectURL(url);
      return Promise.reject(e);
    }
    return new Promise((res, rej) => {
      const fail = e => {
        clearTimeout(to);
        try {
          w.terminate();
        } catch (x) {}
        URL.revokeObjectURL(url);
        rej(e);
      };
      const to = setTimeout(() => fail(tagErr('worker-hello')), 5000);
      w.onerror = ev => {
        try {
          ev.preventDefault();
        } catch (x) {}
        fail(tagErr('worker-error'));
      };
      w.onmessage = ev => {
        if (!ev.data || ev.data.type !== 'hello') return;
        clearTimeout(to);
        URL.revokeObjectURL(url);
        w.onmessage = e2 => this._on(e2.data || {});
        w.onerror = e2 => {
          try {
            e2.preventDefault();
          } catch (x) {}
          this._die('worker-dead');
        };
        w.onmessageerror = () => this._die('worker-dead');
        res(w);
      };
    });
  }
  open() {
    if (this.w) return Promise.resolve(this.w);
    if (!this.opening) {
      this.opening = (async () => {
        let last = null;
        for (const mode of ['module', 'classic']) {
          try {
            this.w = await this._spawn(mode);
            this.mode = mode;
            return this.w;
          } catch (e) {
            last = e;
          }
        }
        throw last || tagErr('worker-open');
      })().finally(() => {
        this.opening = null;
      });
    }
    return this.opening;
  }
  _on(m) {
    const p = this.wait.get(m.id);
    if (!p) return;
    this.wait.delete(m.id);
    clearTimeout(p.to);
    p.res(m);
  }
  _call(msg, transfer, ms) {
    const w = this.w;
    if (!w) return Promise.reject(tagErr('worker-dead'));
    const id = ++this.seq;
    return new Promise((res, rej) => {
      const to = setTimeout(() => {
        if (this.wait.delete(id)) rej(tagErr('worker-timeout'));
      }, ms);
      this.wait.set(id, {
        res,
        rej,
        to
      });
      try {
        w.postMessage({
          ...msg,
          id
        }, transfer || []);
      } catch (e) {
        clearTimeout(to);
        this.wait.delete(id);
        rej(tagErr('worker-post'));
      }
    });
  }
  async load(task, o) {
    await this.open();
    let r = await this._call({
      type: 'load',
      task,
      ...o
    }, null, 45000);
    if (!r.ok && this.mode === 'module' && !this.loaded) {
      // 모듈 워커용 wasm 로더가 없는 배포(직접 올린 예전 사본 등)면 일반 워커로 한 번 더
      this._die('worker-retry', true);
      this.w = await this._spawn('classic');
      this.mode = 'classic';
      r = await this._call({
        type: 'load',
        task,
        ...o
      }, null, 45000);
    }
    if (!r.ok) {
      this.why = r.error || '';
      throw Object.assign(tagErr('worker-load'), {
        detail: r.error
      });
    }
    this.loaded += 1;
    return r.delegate;
  }
  detect(bitmap, t, face, hand, probe) {
    return this._call({
      type: 'frame',
      bitmap,
      t,
      face: !!face,
      hand: !!hand,
      probe: !!probe
    }, [bitmap], 8000);
  }
  _die(code, quiet) {
    if (!quiet) this.why = this.why || code;
    for (const p of this.wait.values()) {
      clearTimeout(p.to);
      p.rej(tagErr(code));
    }
    this.wait.clear();
    const w = this.w;
    this.w = null;
    if (w) {
      try {
        w.postMessage({
          type: 'close'
        });
      } catch (e) {}
      setTimeout(() => {
        try {
          w.terminate();
        } catch (e) {}
      }, 200);
    }
  }
  close() {
    this._die('worker-closed', true);
  }
}
const FACE_MIN = IOS ? 50 : 40; // 얼굴 추론 최소 간격(ms) — 표정은 20~25Hz면 충분(전송은 15Hz)
const FACE_MAX = 180; // 추론이 느린 기기에서 늘어날 수 있는 최대 간격
const HAND_EVERY = IOS ? 260 : 180; // 손 추론 간격(워커)
const HAND_EVERY_MAIN = IOS ? 420 : 300; // 워커를 못 쓸 때(메인 스레드) — 덜 자주

class CameraTracker {
  constructor() {
    this.running = false;
    this.token = 0;
    this.latest = null;
    this.lastFace = 0;
    this.lastTime = -1;
    this.raf = 0;
    this.base = null;
    this.absS = null;
    this.lastIngest = 0;
    this.lastBlend = null;
    this.fileset = null;
    this.lm = null;
    this.hands = null;
    this.handsLoading = false;
    this.handsFailedAt = 0;
    this.handsEnabled = true;
    this.onHand = null;
    this.onHandState = null;
    this.handAt = 0;
    this.cand = null;
    this.candN = 0;
    this.candAt = 0;
    this.palmTrack = [];
    this.fired = {};
    this.firedAny = 0;
    this.lastGesture = null;
    this.loopAt = 0;
    this.detCount = 0;
    this.detAt = 0;
    this.lastFaceMs = 0;
    this.faceCost = 0;
    this.lastHandMs = 0;
    this.handTimer = 0;
    this.handIdle = 0;
    // 추론 위치: faceVia 'main' | 'worker', handVia null(아직) | 'main' | 'worker'
    this.vw = null;
    this.vwBusy = false;
    this.vwErrs = 0;
    this.faceVia = 'main';
    this.handVia = null;
    this.workerWhy = '';
    // 영상→비트맵 추출 상태: src 'video'(MediaPipe 와 같은 요소) | 'grab'(추출 전용 요소), blankN = 연속으로 까만 확인 수
    this.src = 'video';
    this.grab = null;
    this.blankN = 0;
    this.blankAt = 0;
    this.probeAt = 0;
    this.lastMax = -1;
    this.handCost = 0;
    this.handN = 0;
    this.eyes = new EyeGate();
    /* 메롱 픽셀 판정용(입 안 점막). 작은 캔버스 하나에 [입 안 | 볼 | 볼] 을 그려 한 번에 읽습니다. */
    this.px = null;
    this.pxCtx = null;
    this.pxFail = 0;
    this.tpx = {
      muc: 0
    };
    /* 메인 스레드 추론은 rAF 안이 아니라 '그 프레임을 그린 뒤' 별도 작업으로 돌립니다.
     * rAF 안에서 돌리면 추론이 끝날 때까지 그 프레임이 화면에 못 나가 매번 한 프레임씩 밀립니다. */
    this.job = null;
    this.mc = null;
    try {
      this.mc = new MessageChannel();
      this.mc.port1.onmessage = () => this._runJob();
    } catch (e) {
      this.mc = null;
    }
  }
  async start(onPhase) {
    const token = ++this.token;
    const alive = () => {
      if (token !== this.token) throw tagErr('cancelled');
    };
    if (!isFeatureAllowed('camera')) throw tagErr('policy');
    if (!window.isSecureContext || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) throw tagErr('unsupported');
    onPhase && onPhase('카메라 권한 확인 중');
    // 표정 좌표만 쓰므로 입력은 320×240이면 충분 (랜드마크는 0..1 정규화라 화면 표시와 무관)
    const stream = await navigator.mediaDevices.getUserMedia({
      video: {
        facingMode: 'user',
        width: {
          ideal: 320
        },
        height: {
          ideal: 240
        }
      },
      audio: false
    });
    this.stream = stream;
    alive();
    const v = document.createElement('video');
    v.setAttribute('playsinline', '');
    v.setAttribute('aria-hidden', 'true');
    v.muted = true;
    v.autoplay = true;
    v.className = 'hidden-video'; // 1px·투명: 프레임 디코딩용, 표시 안 함
    document.body.appendChild(v);
    this.video = v;
    v.srcObject = stream;
    try {
      await v.play();
    } catch (e) {}
    alive();
    onPhase && onPhase('표정 인식 모델 불러오는 중');
    const MP = window.__LF_MP;
    if (!MP) throw tagErr('mp-load');
    this.faceVia = 'main';
    this.vwBusy = false;
    this.vwErrs = 0;
    this.faceCost = 0;
    this.detAt = 0;
    this.lastTime = -1;
    this.src = 'video';
    this.blankN = 0;
    this.blankAt = 0;
    this.probeAt = 0;
    this.lastMax = -1;
    this.handCost = 0;
    this.handN = 0;
    if (VISION_FLAGS.faceWorker && this._canWorker()) {
      try {
        await withTimeout(this._worker().load('face', mpWorkerOpts(MP, 'face')), 30000, 'worker-timeout');
        this.faceVia = 'worker';
      } catch (e) {
        alive();
        this._workerDown(e);
      }
      alive();
    }
    if (this.faceVia === 'main') await this._faceMain(alive);
    alive();
    this.running = true;
    this.loopAt = performance.now();
    this.detCount = 0;
    this.raf = requestAnimationFrame(this._loop);
    /* 손 모델은 얼굴 첫 추론(셰이더 컴파일)이 끝나고 표정이 몇 프레임 돈 뒤에 올립니다.
     * 워커로 올릴 땐 메인 스레드를 거의 안 쓰므로 조금 일찍. */
    this._scheduleHands(this._canWorker() ? 1200 : 2600);
  }
  async _faceMain(alive) {
    const MP = window.__LF_MP;
    let mp;
    try {
      mp = await withTimeout(MP.load(), 20000, 'mp-load');
    } catch (e) {
      throw tagErr('mp-load');
    }
    alive && alive();
    const fileset = this.fileset || (await withTimeout(mp.FilesetResolver.forVisionTasks(MP.wasm), 20000, 'mp-load').catch(() => {
      throw tagErr('mp-load');
    }));
    alive && alive();
    const opts = delegate => ({
      baseOptions: {
        modelAssetPath: MP.model,
        delegate
      },
      runningMode: 'VIDEO',
      numFaces: 1,
      outputFaceBlendshapes: true
    });
    let lm;
    try {
      lm = await withTimeout(mp.FaceLandmarker.createFromOptions(fileset, opts('GPU')), 25000, 'mp-load');
    } catch (e) {
      alive && alive();
      lm = await withTimeout(mp.FaceLandmarker.createFromOptions(fileset, opts('CPU')), 25000, 'mp-load').catch(() => {
        throw tagErr('mp-load');
      });
    }
    try {
      alive && alive();
    } catch (e) {
      try {
        lm.close();
      } catch (e2) {}
      throw e;
    }
    this.fileset = fileset;
    this.lm = lm;
    this.faceCost = 0;
    this.detCount = 0;
  }
  _canWorker() {
    return !VISION_FLAGS.noWorker && !VW_BROKEN && VisionWorker.ok();
  }
  _worker() {
    if (!this._canWorker()) return null;
    if (!this.vw) this.vw = new VisionWorker();
    return this.vw;
  }
  /* 워커가 안 되면(만들기 실패·모델 실패·멈춤) 이 페이지에선 접고, 맡았던 일을 메인 스레드로 되돌립니다 */
  _workerDown(e) {
    const why = String(e && (e.detail || e.code || e.message) || e || 'worker');
    VW_BROKEN = VW_BROKEN || why;
    this.workerWhy = why;
    const vw = this.vw;
    this.vw = null;
    this.vwBusy = false;
    if (vw) vw.close();
    if (this.handVia === 'worker') {
      this.handVia = null;
      this.handsFailedAt = 0;
      if (this.running) this._scheduleHands(400);
    }
    if (this.faceVia === 'worker') {
      this.faceVia = 'main';
      if (this.running) {
        const tk = this.token;
        this._faceMain(() => {
          if (tk !== this.token) throw tagErr('cancelled');
        }).catch(() => {});
      }
    }
  }
  _loop = () => {
    if (!this.running) return;
    this.raf = requestAnimationFrame(this._loop);
    const v = this.video;
    if (!v || v.readyState < 2 || document.hidden) return; // 화면이 가려져 있으면 쉽니다
    const t = performance.now();
    const viaW = this.faceVia === 'worker';
    /* 메인 스레드 얼굴 추론은 '걸린 시간의 2.2배' 간격 이상으로 — 느린 기기에서 메인 스레드가 추론에 다 먹히지 않게.
     * (빠른 기기는 지금처럼 40/50ms. 아이폰은 프레임마다 돌리면 표정 전송까지 끊김) */
    const every = viaW ? FACE_MIN : clamp(this.faceCost * 2.2, FACE_MIN, FACE_MAX);
    const faceDue = v.currentTime !== this.lastTime && t - this.detAt >= every;
    const handDue = this._handDue(t);
    const paused = this.blankN >= 3 && !VISION_FLAGS.noBlank; // 추출 전용 요소도 까맣고 판단할 증거가 없음 → 손 추론은 쉬고 확인용 프레임만
    const wFace = viaW && faceDue,
      wHand = handDue && this.handVia === 'worker' && !paused;
    const wProbe = paused && !wFace && t - this.probeAt >= 1000;
    if ((wFace || wHand || wProbe) && !this.vwBusy && this.vw) this._toWorker(v, t, wFace, wHand);
    if (this.job) return;
    /* 메인 스레드에서 도는 일은 한 프레임에 하나만 (얼굴 먼저, 손은 얼굴이 쉬는 프레임에) */
    if (faceDue && !viaW && this.lm) this._post('face');else if (handDue && this.handVia === 'main' && this.hands) this._post('hand');
  };
  _post(kind) {
    this.job = kind;
    if (this.mc) {
      try {
        this.mc.port2.postMessage(0);
        return;
      } catch (e) {}
    }
    setTimeout(() => this._runJob(), 0);
  }
  _runJob() {
    const kind = this.job;
    this.job = null;
    const v = this.video;
    if (!kind || !this.running || document.hidden || !v || v.readyState < 2) return;
    const t = performance.now();
    if (kind === 'face' && this.lm) {
      this.lastTime = v.currentTime;
      this.detAt = t;
      const f0 = performance.now();
      try {
        this._ingest(this.lm.detectForVideo(v, t), v);
      } catch (e) {}
      this._faceDone(performance.now() - f0, true);
    } else if (kind === 'hand' && this.hands) {
      this.handAt = t;
      const h0 = performance.now();
      let res = null;
      try {
        res = this.hands.detectForVideo(v, t);
      } catch (e) {
        return;
      }
      this.lastHandMs = performance.now() - h0;
      if (++this.handN > 2) this.handCost = this.handCost ? this.handCost + (this.lastHandMs - this.handCost) * .3 : this.lastHandMs;
      this._judgeHands(res && res.landmarks || [], t);
    }
  }
  _faceDone(ms, mainThread) {
    this.lastFaceMs = ms;
    this.detCount += 1;
    // 처음 몇 번은 셰이더 컴파일이 섞여 크게 나오므로 빼고 천천히 따라갑니다 (간격 조절은 메인 스레드 몫만)
    if (mainThread && this.detCount > 3) this.faceCost = this.faceCost ? this.faceCost + (ms - this.faceCost) * .25 : ms;
  }
  /* 워커에 한 장 보내기: 앞 장이 안 끝났으면 부르지 않음(_loop 에서 vwBusy 확인) */
  _toWorker(v, t, face, hand) {
    const vw = this.vw,
      token = this.token;
    const src = this.src === 'grab' ? this.grab : v;
    if (!src || src.readyState < 2) return; // 추출 전용 요소가 막 붙어 아직 첫 프레임 전
    this.vwBusy = true;
    if (face) {
      this.lastTime = v.currentTime;
      this.detAt = t;
    }
    if (hand) this.handAt = t;
    // 아이폰처럼 320×240 요청을 무시하고 큰 영상을 주는 기기는 긴 변 320으로 줄여 보냄(손 검출 입력은 192×192)
    const W = src.videoWidth || 320,
      H = src.videoHeight || 240;
    const k = Math.min(1, 320 / Math.max(W, H));
    let p;
    try {
      p = k < 1 ? createImageBitmap(src, {
        resizeWidth: Math.round(W * k),
        resizeHeight: Math.round(H * k),
        resizeQuality: 'low'
      }) : createImageBitmap(src);
    } catch (e) {
      p = Promise.reject(e);
    }
    /* 카메라가 켜지고 2.5초 뒤부터 2초마다(의심되면 0.25초마다) 한 장씩 '빈 화면인지'도 봅니다 → _probed */
    const probe = t - this.loopAt > 2500 && t - this.probeAt >= (this.blankN ? 250 : 2000);
    if (probe) this.probeAt = t;
    let bmp = null;
    p.then(b => {
      bmp = b;
      if (token !== this.token || this.vw !== vw) {
        try {
          b.close();
        } catch (e) {}
        return null;
      }
      return vw.detect(b, t, face, hand, probe);
    }).then(r => {
      if (!r || token !== this.token || !this.running || this.vw !== vw) return;
      if (probe && 'blank' in r && this._probed(r)) return;
      if (r.error) {
        if (++this.vwErrs >= 5) this._workerDown(tagErr('worker-frame:' + r.error));
        return;
      }
      this.vwErrs = 0;
      if (face && 'faceMs' in r) {
        this._faceDone(r.faceMs || 0, false);
        if (r.face) this._ingest({
          faceLandmarks: [r.face.lm],
          faceBlendshapes: [{
            categories: r.face.cats
          }]
        }, v);
      }
      if (hand && r.hand) {
        this.lastHandMs = r.handMs || 0;
        this._judgeHands(r.hand, t);
      }
    }).catch(e => {
      try {
        if (bmp) bmp.close();
      } catch (e2) {}
      if (token !== this.token || this.vw !== vw) return;
      // 영상 프레임을 못 뜬 경우(첫 프레임 전 등)는 넘기고, 워커 쪽 문제만 메인 스레드로 되돌림
      if (e && /^worker/.test(e.code || '')) this._workerDown(e);
    }).finally(() => {
      if (token === this.token) this.vwBusy = false;
    });
  }
  /* 빈 화면 판정 — 세 번 연속 까맣다면
   *  ① 'video'(MediaPipe 가 WebGL 로 계속 읽는 요소)에서 → 같은 스트림을 붙인 추출 전용 요소로 바꿔 봄
   *     (그 요소만 비트맵이 까맣게 나오는 환경이 있음: 새 요소는 정상)
   *  ② 추출 전용도 까만데 메인 스레드 얼굴은 얼굴을 보고 있다 → 이 브라우저는 추출이 안 됨 → 워커를 접고 메인으로
   *  ③ 증거가 없으면(얼굴도 안 보임 = 카메라가 가려졌거나 아주 어두움) 접지 않음. 손 추론만 쉬고 1초마다 다시 확인
   *     얼굴까지 워커(?faceworker)면 증거가 없으니 10초 넘게 계속 까마면 메인으로 (메인 얼굴은 WebGL 경로라 볼 수 있음)
   * 돌려주는 값: 워커를 접었으면 true */
  _probed(r) {
    this.lastMax = r.max;
    if (!r.blank) {
      this.blankN = 0;
      this.blankAt = 0;
      return false;
    }
    this.blankN += 1;
    if (!this.blankAt) this.blankAt = performance.now();
    if (VISION_FLAGS.noBlank || this.blankN < 3) return false;
    if (this.src === 'video') {
      this._grabVideo();
      this.src = 'grab';
      this.blankN = 0;
      this.blankAt = 0;
      return false;
    }
    const seen = this.faceVia === 'main' && this.faceVisible;
    if (seen || this.faceVia === 'worker' && performance.now() - this.blankAt > 10000) {
      this._workerDown(tagErr('worker-blank'));
      return true;
    }
    return false;
  }
  _grabVideo() {
    if (this.grab || !this.stream) return this.grab;
    const g = document.createElement('video');
    g.setAttribute('playsinline', '');
    g.setAttribute('aria-hidden', 'true');
    g.muted = true;
    g.autoplay = true;
    // MediaPipe 가 읽지 않는 추출 전용. 클래스 없이 2px·거의 투명 (iOS 는 DOM 에 붙어 있어야 프레임이 갱신되는 경우가 있어 붙임)
    g.style.cssText = 'position:fixed;left:0;top:0;width:2px;height:2px;opacity:.01;pointer-events:none;z-index:-1';
    g.srcObject = this.stream;
    document.body.appendChild(g);
    try {
      const pl = g.play();
      if (pl && pl.catch) pl.catch(() => {});
    } catch (e) {}
    this.grab = g;
    return g;
  }

  /* ── 손 차례인지 (아직 모델이 없으면 올리기만 예약) ── */
  _handDue(t) {
    if (!this.handsEnabled || !this.onHand) return false;
    if (t - this.loopAt < 1500) return false; // 진입 직후(표정 첫 컴파일 전)엔 손을 돌리지 않습니다
    if (!this.handVia) {
      if (!this.handsLoading && !this.handTimer && t - this.handsFailedAt > 20000) this._scheduleHands(400);
      return false;
    }
    // 메인 스레드 폴백은 걸린 시간의 4배 간격 이상으로(최대 1.5초) — 손 추론이 메인 스레드를 다 먹지 않게
    return t - this.handAt >= (this.handVia === 'worker' ? HAND_EVERY : clamp(this.handCost * 4, HAND_EVERY_MAIN, 1500));
  }

  /* ── 손 모델 올리기 예약: 표정이 안정된 뒤 ── */
  _scheduleHands(delay = 2600) {
    if (!this.handsEnabled || this.handVia || this.handsLoading || this.handTimer) return;
    const token = this.token;
    const go = () => {
      this.handTimer = 0;
      if (!this.running || token !== this.token || !this.handsEnabled || this.handVia || this.handsLoading) return;
      /* 얼굴이 6프레임 넘게 돌았거나(정상), 6초가 지나도록 얼굴이 안 잡히면 그냥 올립니다 */
      if (this.detCount < 6 && performance.now() - this.loopAt < 6000) {
        this.handTimer = setTimeout(go, 700);
        return;
      }
      const launch = () => {
        this.handIdle = 0;
        if (!this.running || token !== this.token || !this.handsEnabled || this.handVia) return;
        this._loadHands();
      };
      // 워커는 메인 스레드를 거의 안 쓰므로 바로, 메인 스레드로 올릴 땐 한가한 때
      if (!this._canWorker() && window.requestIdleCallback) this.handIdle = window.requestIdleCallback(launch, {
        timeout: 2500
      });else launch();
    };
    this.handTimer = setTimeout(go, delay);
  }
  async _loadHands() {
    if (this.handsLoading || this.handVia) return;
    this.handsLoading = true;
    const token = this.token;
    const MP = window.__LF_MP;
    try {
      const vw = this._worker();
      if (vw) {
        try {
          await vw.load('hand', mpWorkerOpts(MP, 'hand'));
          if (!this.running || token !== this.token) return;
          this.handVia = 'worker';
          this.onHandState && this.onHandState('ready');
          return;
        } catch (e) {
          if (token !== this.token) return;
          this._workerDown(e); // 이 페이지에선 워커를 접고 아래 메인 스레드 경로로
        }
      }
      // ── 폴백: 지금까지처럼 메인 스레드 ──
      const mp = await MP.load();
      const fileset = this.fileset || (await mp.FilesetResolver.forVisionTasks(MP.wasm));
      const opts = delegate => ({
        baseOptions: {
          modelAssetPath: MP.handModel || HAND_MODEL,
          delegate
        },
        runningMode: 'VIDEO',
        numHands: 2,
        minHandDetectionConfidence: 0.5,
        minHandPresenceConfidence: 0.5,
        minTrackingConfidence: 0.5
      });
      let lm = null;
      try {
        lm = await mp.HandLandmarker.createFromOptions(fileset, opts('GPU'));
      } catch (e) {
        lm = await mp.HandLandmarker.createFromOptions(fileset, opts('CPU'));
      }
      if (!this.running || token !== this.token) {
        try {
          lm.close();
        } catch (e) {}
        return;
      }
      this.fileset = this.fileset || fileset;
      this.hands = lm;
      this.handVia = 'main';
      this.onHandState && this.onHandState('ready');
    } catch (e) {
      this.handsFailedAt = performance.now();
      this.onHandState && this.onHandState('fail');
    } finally {
      if (token === this.token) this.handsLoading = false;
    }
  }
  _judgeHands(lms, t) {
    const mapped = lms.map(h => handGesture(h));
    const found = mapped.filter(Boolean);
    // 두 손을 같이 보이면 손하트 > 브이 > 따봉 > 손바닥 순으로 또렷한 것을 고름
    const order = ['heart', 'v', 'thumb', 'palm'];
    const g = order.find(k => found.indexOf(k) >= 0) || null;
    if (!g) {
      this.cand = null;
      this.candN = 0;
      this.candAt = 0;
      this.palmTrack = [];
      this.lastGesture = null;
      return;
    }
    this.lastGesture = g;
    if (g !== this.cand) {
      this.cand = g;
      this.candN = 1;
      this.candAt = t;
      this.palmTrack = [];
    } else this.candN += 1;
    // 손바닥은 '흔들기' — 최근 2초 동안 손이 좌우로 움직였는지 봅니다 (너무 느리게 감지돼도 두 번은 남게)
    if (g === 'palm') {
      const hand = lms[mapped.indexOf('palm')] || lms[0];
      const cx = hand.reduce((s, p) => s + p.x, 0) / hand.length;
      this.palmTrack.push({
        x: cx,
        t
      });
      while (this.palmTrack.length && t - this.palmTrack[0].t > 2000) this.palmTrack.shift();
      const xs = this.palmTrack.map(q => q.x);
      this.palmSpan = xs.length ? Math.max(...xs) - Math.min(...xs) : 0;
      this.palmWave = xs.length >= 2 && this.palmSpan > 0.05;
    }
    if (this.candN < 2) return; // 두 번 연속 같은 모양이어야 (떨림 방지)
    // 흔들었거나, 손바닥을 1.2초 넘게 또렷이 들고 있으면 인사로 봄
    if (g === 'palm' && !this.palmWave && t - this.candAt < 1200) return;
    this._fireHand(g, t);
  }
  _fireHand(g, t) {
    if (t - (this.fired[g] || 0) < 2600) return; // 같은 동작은 2.6초에 한 번만
    if (t - this.firedAny < 900) return; // 연달아 다른 동작이 튀지 않게
    this.fired[g] = t;
    this.firedAny = t;
    try {
      this.onHand(g);
    } catch (e) {}
  }
  /* ── 메롱 픽셀 판정 ──
   * 왜: MediaPipe blendshape 은 '아랫입술이 확 내려간' 혀만 잡습니다. 실제로는 입을 살짝 벌리고
   * 혀만 내미는 경우(mouthLowerDown .0~.2)가 흔한데 그때 값이 0에 가깝습니다.
   * 입 벌어진 안쪽을 보면 혀는 '점막(붉고 중간 밝기)'으로 채워지고, 이빨은 희고, 입속은 까맣습니다.
   * 점막 판정은 그 사람의 볼 피부에서 잰 Cr(붉은 정도)을 기준으로 하므로 조명·피부톤에 덜 흔들립니다.
   * 비용: 얼굴 프레임당 작은 getImageData 한 번(≈3천 픽셀). */
  _tonguePixels(v, lm) {
    if (this.pxFail > 6 || !v || !v.videoWidth || !lm) return null;
    const W = v.videoWidth,
      H = v.videoHeight;
    const P = i => [lm[i].x * W, lm[i].y * H];
    const up = P(13)[1],
      lo = P(14)[1],
      x0 = P(61)[0],
      x1 = P(291)[0];
    const mw = Math.abs(x1 - x0),
      gap = lo - up;
    if (!(mw >= 9) || !(gap >= 2.2)) return {
      n: 0,
      closed: true,
      muc: 0,
      teeth: 0,
      dark: 0,
      gap,
      mw
    };
    const xm = (x0 + x1) / 2;
    const rw = mw * .62,
      rh = Math.max(1.6, gap * .48); // 아랫입술 안쪽 경계는 뺀다(입술도 점막색)
    const rx = xm - rw / 2,
      ry = up + gap * .14;
    if (ry + rh > H || ry < 0 || rx < 0 || rx + rw > W) return null;
    // 볼 두 곳(피부 기준) — 입꼬리 바깥, 같은 높이
    const pw = Math.max(6, Math.round(mw * .34));
    const py = Math.max(0, Math.min(H - pw, up + gap * .2 - pw / 2));
    const pl = [x0 - pw * .9, py];
    const pr = [x1 + pw * .9 - pw, py];
    if (!this.px) {
      const c = document.createElement('canvas');
      c.width = 112;
      c.height = 64;
      this.px = c;
      this.pxCtx = c.getContext('2d', {
        willReadFrequently: true
      });
    }
    const cx = this.pxCtx;
    const iw = Math.max(2, Math.min(56, Math.round(rw))),
      ih = Math.max(2, Math.min(56, Math.round(rh)));
    try {
      cx.clearRect(0, 0, 112, 64);
      cx.drawImage(v, rx, ry, rw, rh, 0, 0, iw, ih);
      cx.drawImage(v, Math.max(0, pl[0]), Math.max(0, pl[1]), pw, pw, 62, 0, 16, 16);
      cx.drawImage(v, Math.min(W - pw, Math.max(0, pr[0])), Math.max(0, pr[1]), pw, pw, 82, 0, 16, 16);
      const d = cx.getImageData(0, 0, 112, 64).data;
      // 볼 기준(중앙값 Cr·Y)
      const crs = [],
        ys = [];
      for (let y = 0; y < 16; y++) for (let x = 62; x < 98; x++) {
        if (x >= 78 && x < 82) continue;
        const i = (y * 112 + x) * 4;
        const r = d[i],
          g = d[i + 1],
          b = d[i + 2];
        crs.push(.5 * r - .4187 * g - .0813 * b + 128);
        ys.push(.299 * r + .587 * g + .114 * b);
      }
      if (crs.length < 40) return null;
      const med = a => {
        a.sort((p, q) => p - q);
        return a[a.length >> 1];
      };
      const sCr = med(crs),
        sY = med(ys);
      /* 볼이 거의 까망이면(프레임 미준비·카메라 가림) '점막 없음'으로 단정하지 않고 판단을 건너뜁니다.
       * 그러지 않으면 기존 모양 판정까지 ×.3 으로 깎여 예전보다 못해집니다. */
      if (!(sY >= 20) || !(sCr >= 118)) return null;
      let n = 0,
        muc = 0,
        teeth = 0,
        dark = 0;
      for (let y = 0; y < ih; y++) for (let x = 0; x < iw; x++) {
        const i = (y * 112 + x) * 4;
        const r = d[i],
          g = d[i + 1],
          b = d[i + 2];
        const Y = .299 * r + .587 * g + .114 * b;
        const Cr = .5 * r - .4187 * g - .0813 * b + 128;
        const mx = r > g ? r > b ? r : b : g > b ? g : b;
        const mn = r < g ? r < b ? r : b : g < b ? g : b;
        const S = mx > 0 ? (mx - mn) / mx : 0;
        if (d[i + 3] < 250) continue; // 아직 안 그려진/반투명 픽셀은 세지 않음
        n++;
        // 밝기 문턱은 그 사람 볼 밝기 기준으로 — 어두운 방에서도 혀가 '까만 입속'으로 묻히지 않게
        if (Y < Math.min(88, sY * .55)) {
          dark++;
          continue;
        }
        if (Y > Math.max(120, sY * 1.02) && S < .34) {
          teeth++;
          continue;
        } // 흰 이빨
        if (Cr - sCr > 7 && S > .26 && Y < sY * 1.30) muc++;
      }
      if (n < 12) return null;
      return {
        n,
        muc: muc / n,
        teeth: teeth / n,
        dark: dark / n,
        gap,
        mw
      };
    } catch (e) {
      this.pxFail++;
      this.px = null;
      this.pxCtx = null;
      return null;
    }
  }
  _ingest(res, v) {
    const lm = res && res.faceLandmarks && res.faceLandmarks[0];
    const cats = res && res.faceBlendshapes && res.faceBlendshapes[0] && res.faceBlendshapes[0].categories;
    if (!lm || !cats) return;
    const b = {};
    for (const c of cats) b[c.categoryName] = c.score;
    this.lastBlend = b;
    const abs = exprFromFace(b, lm, v);
    const t = performance.now();
    const dt = this.lastIngest ? Math.min(.2, (t - this.lastIngest) / 1000) : .033;
    this.lastIngest = t;
    // 표정 값만 한 번 더 짧게 평활 — 프레임 사이 감지 떨림이 표정으로 새지 않게 (기준선·변화는 이 값으로)
    const s0 = this.absS || (this.absS = {
      ...abs
    });
    for (const k of BASE_KEYS) s0[k] += (abs[k] - s0[k]) * .3;
    if (!this.base) {
      this.base = {};
      for (const k of BASE_KEYS) this.base[k] = s0[k];
    } else for (const k of BASE_KEYS) {
      const bs = this.base[k],
        val = s0[k];
      this.base[k] = val < bs ? bs + (val - bs) * Math.min(1, dt * 1) // 내려갈 때: 1초 안에 따라감
      : bs + (val - bs) * Math.min(1, dt * .03); // 올라갈 때: 아주 느리게(~30초)
    }
    const eyes = this.eyes.step(b, lm, v, abs, t); // 눈은 EyeGate 가 따로 (윙크 래치 포함)
    /* ── 메롱 ──
     * (1) 모양(블렌드셰이프): 아랫입술이 내려가고 입이 열린 혀 — 확실한 혀는 여기서 1.0.
     * (2) 픽셀: 입 안이 점막으로 찬 경우 — 블렌드셰이프가 안 서는 '살짝 내민 혀'를 잡는다.
     * 사람마다 조명·피부가 달라 기준선(볼 점막 비율)을 아주 느리게 익히고 빼 줍니다.
     * (3) 시간: 말할 때 스치는 모양은 1~2프레임 만에 흔들려 사라지고, 혀는 유지됩니다.
     *     .18 만 되어도 2프레임 이어지면 보이고, 3프레임이면 온전히(예전엔 .3 미만은 아예 0). */
    /* 픽셀 경로 비용 안전장치 — 아주 느린 기기에서만 끕니다.
     * 처음 10프레임은 워밍업으로 빼고, 이동평균이 15ms 를 30프레임 넘게 유지할 때 한 번 끕니다(그 뒤엔 기존 식). */
    let pxR = null;
    if (this.pxCost == null || this.pxCost < 15) {
      const p0 = performance.now();
      pxR = this._tonguePixels(v, lm);
      const pms = performance.now() - p0;
      this.pxN = (this.pxN || 0) + 1;
      if (this.pxN > 10) {
        this.pxCost = this.pxCost == null ? pms : this.pxCost * .95 + pms * .05;
        this.pxSlow = this.pxCost >= 15 ? (this.pxSlow || 0) + 1 : 0;
        if (this.pxSlow > 30 && !this.pxWarned) {
          this.pxWarned = true;
          this.pxFail = 99;
        }
      }
    }
    let px = 0;
    if (pxR && pxR.n >= 12) {
      const base = this.tpx.muc; // 그 사람의 '입 안 점막' 기준선
      const fill = clamp((pxR.muc - base - .26) / .38);
      const clean = 1 - clamp((pxR.teeth - .40) / .45); // 이빨이 가득 차면 혀가 아님
      px = pxR.dark > .72 ? 0 : clamp(fill * clean * 1.15);
      // 기준선은 천천히(약 12초) — 혀가 나와 있는 동안은 올리지 않음
      const kBase = dt > 0 ? Math.min(.08, dt * .08) : 0;
      if (px < .25 && kBase > 0) this.tpx.muc += (clamp(pxR.muc, 0, .6) - this.tpx.muc) * kBase;
    }
    /* 모양(블렌드셰이프)만으로 .6 미만인 약한 값은 '입속이 까맣게 보이면' 혀로 보지 않습니다.
     * 크게 벌린 입·하품은 아랫입술이 내려가 ld 가 .2~.4 로 서는데, 그때 입 안은 점막이 아니라 까만 구멍입니다.
     * 확실한 혀(ld ≥ .5)는 그대로 인정하고, 애매한 값만 점막 근거를 요구합니다. */
    let blend = abs.tongue || 0;
    if (pxR) {
      const closed = pxR.closed || pxR.n < 12;
      const supported = !closed && pxR.muc >= .30 && pxR.dark < .55;
      /* 입 안이 까만 구멍(하품·큰 입)이면 혀가 아닙니다. */
      /* 이빨 비율 문턱은 .60 — 웃으며 혀를 내밀면 이빨이 .35~.50 사이로 오르내려 .45 로 두면 혀가 깜빡였습니다. */
      const contra = closed || pxR.muc < .25 && (pxR.dark >= .55 || pxR.teeth >= .60);
      /* 확실한 혀(ld ≥ .6)는 턱을 크게 안 벌린 얼굴이면 점막이 안 보여도(이빨에 가려) 인정합니다. */
      const strong = blend >= .6 && !(b.jawOpen >= .55);
      if (!supported && (contra || !strong)) blend = Math.min(blend * .3, .15);
    }
    const tg = Math.max(blend, px);
    const th = this.tng || (this.tng = {
      hold: 0,
      holdPx: 0,
      pxOn: false,
      until: 0
    });
    if (tg >= .18) {
      /* 한 프레임만 튀어서는 확정되지 않게 — 강한 모양 1.5·약한 모양 1 씩 쌓고 3을 넘어야 보입니다.
       * 점막 근거는 '두 프레임 연속'(holdPx 4)에 확정되고, 한 프레임 빠져도 버팁니다(pxOn). */
      th.hold = Math.min(6, th.hold + (tg >= .55 ? 1.5 : 1));
      if (px >= .25) th.holdPx = Math.min(4, th.holdPx + 2);else th.holdPx = Math.max(0, th.holdPx - 1.5);
    } else {
      th.hold = Math.max(0, th.hold - 1.6);
      th.holdPx = Math.max(0, th.holdPx - 1.6);
    }
    if (th.holdPx >= 4) th.pxOn = true;else if (th.holdPx < 2) th.pxOn = false;
    const gate = Math.max(clamp((th.hold - 3) / 1.5), th.pxOn ? 1 : 0);
    let tongueGate = tg * gate;
    if (tongueGate >= .1) th.until = t + 240; // 확정되면 잠깐 유지(짧은 메롱도 보이게)
    else if (t < th.until) tongueGate = Math.max(tongueGate, Math.min(.5, th.last || 0));
    if (tongueGate >= .1) th.last = tongueGate;
    this.tpxLast = pxR ? {
      ...pxR,
      px,
      hold: th.hold,
      gate
    } : {
      px,
      hold: th.hold,
      gate
    };
    if (typeof window !== 'undefined' && window.__lfLogOn) {
      (window.__lfLog = window.__lfLog || []).push({
        vt: +(v && v.currentTime || 0).toFixed(2),
        tg: +tongueGate.toFixed(2),
        px: +px.toFixed(2),
        blend: +(abs.tongue || 0).toFixed(2),
        muc: pxR ? +pxR.muc.toFixed(2) : -1,
        dark: pxR ? +pxR.dark.toFixed(2) : -1,
        teeth: pxR ? +pxR.teeth.toFixed(2) : -1,
        gap: pxR ? +pxR.gap.toFixed(1) : -1,
        jaw: +(b.jawOpen || 0).toFixed(2),
        cost: +(this.pxCost || 0).toFixed(1)
      });
      if (window.__lfLog.length > 6000) window.__lfLog.shift();
    }
    const raw = {
      ...abs,
      ...exprChange(s0, this.base),
      ...eyes,
      tongue: tongueGate
    };
    const s = this.latest || raw;
    const out = {};
    for (const k of EXPR_KEYS) {
      if (EYE_KEYS.has(k)) {
        out[k] = raw[k];
        continue;
      }
      const a = smoothRate(k);
      out[k] = s[k] + (raw[k] - s[k]) * a;
    }
    if (eyes.winkL || eyes.winkR) out.squint = Math.min(out.squint, .3); // 윙크 중 뺨이 올라가도 반대쪽 눈은 또렷이
    this.latest = out;
    this.lastFace = performance.now();
  }
  get faceVisible() {
    return this.running && performance.now() - this.lastFace < 800;
  }
  get() {
    return this.faceVisible ? this.latest : null;
  }
  stop() {
    this.token++;
    this.running = false;
    this.base = null;
    this.absS = null;
    this.lastIngest = 0;
    this.lastBlend = null;
    this.cand = null;
    this.candN = 0;
    this.candAt = 0;
    this.palmTrack = [];
    this.lastGesture = null;
    this.handAt = 0;
    if (this.handTimer) {
      clearTimeout(this.handTimer);
      this.handTimer = 0;
    }
    if (this.handIdle && window.cancelIdleCallback) {
      window.cancelIdleCallback(this.handIdle);
    }
    this.handIdle = 0;
    this.detCount = 0;
    this.loopAt = 0;
    this.job = null;
    this.faceCost = 0;
    this.detAt = 0;
    this.lastTime = -1;
    cancelAnimationFrame(this.raf);
    try {
      this.stream && this.stream.getTracks().forEach(t => t.stop());
    } catch (e) {}
    try {
      this.video && this.video.remove();
    } catch (e) {}
    try {
      this.lm && this.lm.close();
    } catch (e) {}
    try {
      this.hands && this.hands.close();
    } catch (e) {}
    if (this.vw) {
      this.vw.close();
      this.vw = null;
    }
    this.vwBusy = false;
    this.vwErrs = 0;
    this.handVia = null;
    this.faceVia = 'main';
    this.handsLoading = false;
    this.eyes.reset();
    this.tng = null;
    this.px = null;
    this.pxCtx = null;
    this.pxFail = 0;
    this.tpx = {
      muc: 0
    };
    this.tpxLast = null;
    this.pxCost = null;
    this.pxWarned = false;
    this.pxN = 0;
    this.pxSlow = 0;
    if (this.grab) {
      try {
        this.grab.srcObject = null;
        this.grab.remove();
      } catch (e) {}
      this.grab = null;
    }
    this.src = 'video';
    this.blankN = 0;
    this.blankAt = 0;
    this.probeAt = 0;
    this.handCost = 0;
    this.handN = 0;
    this.stream = null;
    this.video = null;
    this.lm = null;
    this.hands = null;
    this.fileset = null;
    this.latest = null;
  }
}
const INAPP = (() => {
  // 카톡·인스타·줌 같은 앱 안 브라우저 — 여기선 마이크가 막히는 일이 흔함
  try {
    return /KAKAOTALK|Instagram|FBAN|FBAV|FB_IAB|Line\/|NAVER|DaumApps|everytime|Threads|SnapChat/i.test(navigator.userAgent);
  } catch (e) {
    return false;
  }
})();
/* 권한 안내는 '지금 쓰는 브라우저 이름'으로 — 아이폰 크롬(CriOS)에 'Safari'라고 하면 헷갈립니다 */
const APPNAME = (() => {
  try {
    const ua = navigator.userAgent;
    if (/KAKAOTALK/i.test(ua)) return '카카오톡';
    if (/Instagram/i.test(ua)) return '인스타그램';
    if (/Threads/i.test(ua)) return '스레드';
    if (/NAVER/i.test(ua)) return '네이버 앱';
    if (/DaumApps/i.test(ua)) return '다음 앱';
    if (/Line\//i.test(ua)) return '라인';
    return '앱';
  } catch (e) {
    return '앱';
  }
})();
const BNAME = (() => {
  try {
    const ua = navigator.userAgent;
    if (/CriOS/i.test(ua)) return 'Chrome';
    if (/FxiOS/i.test(ua)) return 'Firefox';
    if (/EdgiOS|Edg\//i.test(ua)) return 'Edge';
    if (/Whale/i.test(ua)) return 'Whale';
    if (/SamsungBrowser/i.test(ua)) return 'Samsung Internet';
    if (/OPiOS|OPR\//i.test(ua)) return 'Opera';
    if (/Chrome\//i.test(ua)) return 'Chrome';
    if (/Firefox\//i.test(ua)) return 'Firefox';
    if (/Safari\//i.test(ua)) return 'Safari';
    return '브라우저';
  } catch (e) {
    return '브라우저';
  }
})();
function micReason(err) {
  switch (err && (typeof err.code === 'string' ? err.code : err.name) || '') {
    case 'policy':
      return '이 화면에서는 마이크가 막혀 있어요';
    case 'unsupported':
      return '이 브라우저에선 마이크를 쓸 수 없어요 (https 필요)';
    case 'NotAllowedError':
    case 'SecurityError':
      return INAPP ? `지금 ${APPNAME} 안에선 마이크가 막혀요 · 사파리·크롬으로 열어 주세요` : IOS ? `마이크 권한이 없어요 · 설정 > ${BNAME} > 마이크를 허용하고, 주소창 아이콘에서도 허용해 주세요` : '마이크 권한이 없어요 · 주소창 옆 자물쇠에서 허용해 주세요';
    case 'NotReadableError':
      return '다른 앱이 마이크를 쓰고 있어요 · 통화·녹음 앱을 끄고 다시';
    case 'NotFoundError':
      return '마이크를 찾지 못했어요';
    default:
      return '마이크를 켜지 못했어요 · 다시 눌러 주세요';
  }
}
try {
  window.__lfMicReason = micReason;
} catch (e) {} // 브라우저별 마이크 안내 문구 확인용
function cameraReason(err) {
  switch (err && (typeof err.code === 'string' ? err.code : err.name) || '') {
    case 'policy':
      return '이 화면에서는 카메라가 막혀 있어요. 시뮬레이션으로 보여 드려요.';
    case 'unsupported':
      return '이 브라우저에선 카메라를 쓸 수 없어요 (https 필요). 시뮬레이션으로 동작 중.';
    case 'NotAllowedError':
    case 'SecurityError':
      return '카메라 권한이 없어요. 시뮬레이션으로 동작 중.';
    case 'NotFoundError':
    case 'OverconstrainedError':
      return '전면 카메라를 찾지 못했어요. 시뮬레이션으로 동작 중.';
    case 'NotReadableError':
      return '다른 앱이 카메라를 쓰고 있어요. 시뮬레이션으로 동작 중.';
    case 'mp-load':
      return '표정 인식 모델을 불러오지 못했어요. 시뮬레이션으로 동작 중.';
    default:
      return '카메라를 시작하지 못했어요. 시뮬레이션으로 동작 중.';
  }
}

/* ════════════════════════════════════════════════════════════════
 * 7. 음성 (프로토타입: 마이크 음량만 측정, 실제 전송은 PeerTransport 단계)
 * ════════════════════════════════════════════════════════════════ */
class MicMeter {
  /* iOS는 카메라가 켜진 채로 마이크를 따로 요청하면 제약(echoCancellation 등)에서 거부하거나
   * 트랙이 바로 죽는 일이 있습니다. 실패하면 제약을 비우고 한 번 더 물어보고,
   * 그래도 안 되면 '왜 안 되는지'를 그대로 올려 보내 안내 문구로 바꿉니다. */
  async start() {
    if (!isFeatureAllowed('microphone')) throw tagErr('policy');
    if (!window.isSecureContext || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) throw tagErr('unsupported');
    if (this.pending) return this.pending;
    this.pending = this._start().finally(() => {
      this.pending = null;
    });
    return this.pending;
  }
  async _start() {
    this._close(); // 이전 스트림·분석기 정리 (iOS에서 두 번 잡으면 이전 트랙이 죽음)
    /* 1) 가장 무난한 제약 → 2) 제약을 아예 비운 최소 요청(iOS 크롬이 제약 때문에 거부할 때) → 3) 자동 게인까지
     * iOS 크롬은 카메라가 이미 도는 중에 마이크를 잡으면 NotReadableError로 한 번 튕기는 일이 있어 0.45초 뒤 한 번 더 시도합니다. */
    const tries = [{
      audio: {
        echoCancellation: true,
        noiseSuppression: true
      }
    }, {
      audio: true
    }, {
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true
      }
    }];
    let last = null;
    for (let round = 0; round < 2; round++) {
      for (const c of tries) {
        try {
          this.stream = await navigator.mediaDevices.getUserMedia(c);
          last = null;
          break;
        } catch (e) {
          last = e;
        }
      }
      if (this.stream) break;
      const nm = last && (last.name || last.code) || '';
      if (round === 0 && (nm === 'NotReadableError' || nm === 'AbortError')) await new Promise(r => setTimeout(r, 450));else break;
    }
    if (last || !this.stream) throw last || tagErr('no-stream');
    const track = this.stream.getAudioTracks()[0];
    if (!track) {
      this._close();
      throw tagErr('no-track');
    }
    track.enabled = true;
    if (track.readyState !== 'live') {
      this._close();
      throw tagErr('NotReadableError');
    }
    this.track = track;
    track.addEventListener('ended', () => {
      this.endedAt = now();
    }); // iOS가 통화·백그라운드 전환으로 끊는 경우
    // iOS: 통화 중에 AudioContext를 만들면 받은 소리가 수화부로 가거나 아주 작아짐(WebKit 218012) → 음량 막대만 포기
    if (IOS) return;
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      this.ctx = new AC();
      const src = this.ctx.createMediaStreamSource(this.stream);
      this.an = this.ctx.createAnalyser();
      this.an.fftSize = 512;
      src.connect(this.an);
      this.buf = new Float32Array(this.an.fftSize);
    } catch (e) {
      this.ctx = null;
      this.an = null;
    }
  }
  get live() {
    return !!(this.an || this.track && this.track.readyState === 'live');
  } // iOS는 막대 없이도 '켜짐'
  get alive() {
    return !!(this.stream && this.track && this.track.readyState === 'live' && this.track.enabled);
  }
  level() {
    if (!this.an) return 0;
    this.an.getFloatTimeDomainData(this.buf);
    let s = 0;
    for (let i = 0; i < this.buf.length; i++) s += this.buf[i] * this.buf[i];
    const db = 20 * Math.log10(Math.sqrt(s / this.buf.length) + 1e-6);
    return clamp((db + 58) / 40);
  }
  _close() {
    try {
      this.stream && this.stream.getTracks().forEach(t => t.stop());
    } catch (e) {}
    try {
      this.ctx && this.ctx.close().catch(() => {});
    } catch (e) {}
    this.stream = null;
    this.ctx = null;
    this.an = null;
    this.buf = null;
    this.track = null;
    this.endedAt = 0;
  }
  stop() {
    this._close();
  }
}

/* ════════════════════════════════════════════════════════════════
 * 8. 선 얼굴 렌더러 (SVG, rAF로 직접 갱신 — React 리렌더 없음)
 * ════════════════════════════════════════════════════════════════ */
function faceGeom(e, tt, cry) {
  const lx = e.lookX * 7,
    ly = e.lookY * 5;
  const eye = (cx, cy, blink, sq, wink) => {
    const x = cx + lx,
      y = cy + ly;
    if (wink) {
      // 윙크: 위로 볼록한 감은 눈 선 (반대쪽은 그대로 띠 있음)
      const w = 10 + 2 * clamp(sq);
      return `M${f1(x - w)} ${f1(y + 3)}Q${f1(x)} ${f1(y - 8)} ${f1(x + w)} ${f1(y + 3)}`;
    }
    const open = clamp(1 - blink),
      s = clamp(sq);
    const w = 11 + 1.5 * s;
    const top = 28 * open * (1 - .35 * s) - 9 * (1 - open);
    let bot = 28 * open * (1 - 1.25 * s) + 9 * (1 - open) * (1 - s) - 11 * s;
    if (top + bot < 0) bot = -top; // 감은 눈/웃는 눈에서 곡선이 뒤집히지 않게
    return `M${f1(x - w)} ${f1(y)}Q${f1(x)} ${f1(y - top)} ${f1(x + w)} ${f1(y)}Q${f1(x)} ${f1(y + bot)} ${f1(x - w)} ${f1(y)}Z`;
  };
  const brow = (cx, inward) => {
    // inward: 얼굴 중심 쪽 방향(+1 / -1)
    const by = 101 - 9 * e.browUp + 6 * e.frown + ly * .6;
    const xIn = cx + lx + inward * (17 + 3 * e.frown);
    const xOut = cx + lx - inward * 17;
    const yIn = by + 9 * e.frown - 3 * e.browUp;
    const yOut = by - 2 * e.frown + e.browUp;
    const arch = 7 - 6 * e.frown + 4 * e.browUp;
    return `M${f1(xOut)} ${f1(yOut)}Q${f1((xIn + xOut) / 2)} ${f1((yIn + yOut) / 2 - arch * 2)} ${f1(xIn)} ${f1(yIn)}`;
  };
  const cryOn = !!cry;
  const sm = clamp(cryOn ? 0 : e.smile),
    j = clamp(e.jaw),
    fr = clamp(cryOn ? Math.max(e.frown, .9) : e.frown),
    tg = clamp(cryOn ? 0 : e.tongue);
  // 윙크: 보낸 쪽이 확정한 신호(winkL/R)가 먼저. 신호가 없으면(구버전 앱) 예전처럼 한쪽이 뚜렷하게 더 감겼을 때만.
  //  반대쪽은 확실히 뜨게 둔다 (양눈 깜짝임과 구분)
  const wL = (e.winkL || 0) > .5,
    wR = !wL && (e.winkR || 0) > .5;
  const winkL = wL || !wR && e.blinkL > .6 && e.blinkL - e.blinkR > .32;
  const winkR = wR || !wL && e.blinkR > .6 && e.blinkR - e.blinkL > .32;
  let bl = winkL ? 1 : winkR ? Math.min(e.blinkL, .28) : e.blinkL;
  let br = winkR ? 1 : winkL ? Math.min(e.blinkR, .28) : e.blinkR;
  if (cryOn) {
    bl = Math.min(bl, .12);
    br = Math.min(br, .12);
  } // 울 땐 눈을 뜬 채로 눈물이 보이게
  const jo = cryOn ? 0 : Math.max(j, tg * .62); // 혀를 내밀면 입이 조금 벌어진다 (혀가 나올 자리)
  const mx = 150 + lx * .6,
    my = 205 + ly * .5;
  /* 우는 중(😢): 입꼬리가 확실히 거꾸로 축 처진 울상 */
  const w = cryOn ? 15 + 3 * fr : 22 + 16 * sm - 8 * jo * (1 - sm * .5);
  const cy = cryOn ? my + 7 : my - 7 * sm + 5 * fr * (1 - sm);
  const curve = cryOn ? -(13 + 8 * fr) : 16 * sm - 9 * fr * (1 - sm) + 2;
  const open = cryOn ? 2.5 : 34 * jo;
  const upY = cy + curve * (1 - .6 * jo) - open * .55;
  const loY = cy + curve + open;
  const c = w * (.55 + .45 * jo);
  const mouth = `M${f1(mx - w)} ${f1(cy)}C${f1(mx - c)} ${f1(upY)} ${f1(mx + c)} ${f1(upY)} ${f1(mx + w)} ${f1(cy)}C${f1(mx + c)} ${f1(loY)} ${f1(mx - c)} ${f1(loY)} ${f1(mx - w)} ${f1(cy)}Z`;
  /* 메롱: 아랫입술 가운데서 톡 내민 둥근 혀 (입 벌어진 만큼 아래로 길게) */
  let tongue = '',
    tongueLine = '';
  if (tg > .08) {
    const tw = 5.5 + 4.5 * tg;
    const tTop = cy + curve * .45 + 1;
    const tTip = loY + 2 + 9 * tg;
    const tMid = (tTop + tTip) / 2;
    tongue = `M${f1(mx - tw)} ${f1(tTop)}C${f1(mx - tw * 1.18)} ${f1(tMid)} ${f1(mx - tw * .82)} ${f1(tTip)} ${f1(mx)} ${f1(tTip)}C${f1(mx + tw * .82)} ${f1(tTip)} ${f1(mx + tw * 1.18)} ${f1(tMid)} ${f1(mx + tw)} ${f1(tTop)}Z`;
    tongueLine = `M${f1(mx)} ${f1(tTop + 3.5)}L${f1(mx)} ${f1(tTip - 2.5 - 2 * tg)}`;
  }
  /* 눈물: 눈 밑에서 또르르 흘러내리는 물방울 4개 (좌우 눈 아래 번갈아) */
  const tears = [];
  for (let i = 0; i < 4; i++) {
    const side = i < 2 ? 108 : 192; // 왼눈 / 오른눈
    const phase = i < 2 ? i === 0 ? 0 : .52 : i === 2 ? .26 : .78;
    const p = (tt / 1500 + phase) % 1; // 0..1 로 흘러내림
    const cx = side + (i < 2 ? -1 : 1) * (1.5 + p * 2.5);
    const cyT = 158 + p * 36;
    const r = 3.4 + 1.4 * Math.sin(tt / 230 + i * 1.7);
    const op = cryOn ? clamp(Math.min(p * 6, (1 - p) * 2.6)) : 0;
    tears.push({
      d: `M${f1(cx)} ${f1(cyT - r * 2.1)}C${f1(cx + r)} ${f1(cyT - r * .5)} ${f1(cx + r)} ${f1(cyT + r)} ${f1(cx)} ${f1(cyT + r * 1.2)}C${f1(cx - r)} ${f1(cyT + r)} ${f1(cx - r)} ${f1(cyT - r * .5)} ${f1(cx)} ${f1(cyT - r * 2.1)}Z`,
      op
    });
  }
  return {
    tears,
    browL: brow(108, 1),
    browR: brow(192, -1),
    eyeL: eye(108, 142, bl, cryOn ? 0 : e.squint, cryOn ? false : winkL),
    eyeR: eye(192, 142, br, cryOn ? 0 : e.squint, cryOn ? false : winkR),
    mouth,
    tongue,
    tongueLine,
    cheekY: 181 - 9 * sm,
    cheekRx: 17 + 3 * sm,
    cheekRy: 9 + 2 * sm,
    cheekOp: clamp(.035 + .11 * sm),
    tongueOp: tg > .08 ? clamp(.16 + tg * 1.15) : 0
  };
}
const REDUCED = (() => {
  try {
    return matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch (e) {
    return false;
  }
})();
const FINE_POINTER = (() => {
  try {
    return matchMedia('(pointer: fine)').matches;
  } catch (e) {
    return false;
  }
})();

/* smooth: 표정을 따라가는 속도 배율. 중계(4~7Hz)로 띄엄띄엄 오는 상대 얼굴은
 *  낮춰서(≈0.45) 천천히 이어 붙이면 뚝뚝 끊기지 않고 흐르듯 움직입니다.
 * cry: 😢 고정 이모지가 켜진 사람 — 눈 밑 물방울 + 거꾸로 처진 입. */
function Face({
  getTarget,
  getDim,
  className,
  startClosed = true,
  cry = false,
  smooth = 1
}) {
  const els = useRef({});
  const tRef = useRef(getTarget);
  tRef.current = getTarget;
  const dRef = useRef(getDim);
  dRef.current = getDim;
  const cRef = useRef(cry);
  cRef.current = cry;
  const sRef = useRef(smooth);
  sRef.current = smooth;
  const fid = useMemo(() => 'soft' + rid(6), []);
  useEffect(() => {
    const cur = {
      ...NEUTRAL,
      blinkL: startClosed ? 1 : 0,
      blinkR: startClosed ? 1 : 0
    };
    let dim = startClosed ? 0 : 1,
      last = performance.now(),
      raf = 0;
    const step = t => {
      const dt = Math.min(100, t - last);
      last = t;
      const tgt = tRef.current && tRef.current() || NEUTRAL;
      const mul = sRef.current || 1;
      for (const k of EXPR_KEYS) {
        const rate = (k.startsWith('blink') || k.startsWith('wink') ? .62 : k === 'tilt' ? .22 : k === 'lookX' || k === 'lookY' ? .3 : .32) * mul;
        const a = 1 - Math.pow(1 - rate, dt / 16.67);
        cur[k] += ((tgt[k] || 0) - cur[k]) * a;
      }
      const dT = dRef.current ? dRef.current() : 1;
      dim += (dT - dim) * (1 - Math.pow(.93, dt / 16.67));
      const g = faceGeom(cur, t, cRef.current),
        r = els.current;
      if (r.root) {
        const breathe = REDUCED ? 0 : Math.sin(t / 1700) * 1.4;
        r.root.setAttribute('transform', `translate(0 ${f1(breathe)}) rotate(${f1(cur.tilt)} 150 165)`);
        r.root.setAttribute('opacity', dim.toFixed(3));
        r.browL.setAttribute('d', g.browL);
        r.browR.setAttribute('d', g.browR);
        r.eyeL.setAttribute('d', g.eyeL);
        r.eyeR.setAttribute('d', g.eyeR);
        r.mouth.setAttribute('d', g.mouth);
        // 메롱: 혀는 아랫입술 뒤에서 나오는 것처럼 입 위에 그린다
        r.tongue.setAttribute('d', g.tongue);
        r.tongue.setAttribute('opacity', g.tongueOp.toFixed(3));
        r.tongueLine.setAttribute('d', g.tongueLine);
        r.tongueLine.setAttribute('opacity', (g.tongueOp * .75).toFixed(3));
        for (const ch of [r.cheekL, r.cheekR]) {
          ch.setAttribute('cy', f1(g.cheekY));
          ch.setAttribute('rx', f1(g.cheekRx));
          ch.setAttribute('ry', f1(g.cheekRy));
          ch.setAttribute('opacity', g.cheekOp.toFixed(3));
        }
        // 😢 눈물: 눈 밑 물방울 4개
        g.tears.forEach((td, i) => {
          const el = r['tear' + i];
          if (!el) return;
          el.setAttribute('d', td.d);
          el.setAttribute('opacity', td.op.toFixed(3));
        });
      }
      raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, []);
  const ref = k => n => {
    els.current[k] = n;
  };
  return /*#__PURE__*/React.createElement("svg", {
    className: className,
    viewBox: "28 38 244 244",
    role: "img",
    "aria-label": "\uC120\uC73C\uB85C \uADF8\uB9B0 \uD45C\uC815"
  }, /*#__PURE__*/React.createElement("defs", null, /*#__PURE__*/React.createElement("filter", {
    id: fid,
    x: "-50%",
    y: "-50%",
    width: "200%",
    height: "200%"
  }, /*#__PURE__*/React.createElement("feGaussianBlur", {
    stdDeviation: "5"
  }))), /*#__PURE__*/React.createElement("g", {
    ref: ref('root'),
    opacity: "0"
  }, /*#__PURE__*/React.createElement("ellipse", {
    ref: ref('cheekL'),
    cx: "80",
    cy: "181",
    rx: "17",
    ry: "9",
    fill: "#ffffff",
    opacity: "0",
    filter: `url(#${fid})`
  }), /*#__PURE__*/React.createElement("ellipse", {
    ref: ref('cheekR'),
    cx: "220",
    cy: "181",
    rx: "17",
    ry: "9",
    fill: "#ffffff",
    opacity: "0",
    filter: `url(#${fid})`
  }), /*#__PURE__*/React.createElement("path", {
    ref: ref('browL'),
    fill: "none",
    stroke: "#f2f2f2",
    strokeWidth: "5",
    strokeLinecap: "round"
  }), /*#__PURE__*/React.createElement("path", {
    ref: ref('browR'),
    fill: "none",
    stroke: "#f2f2f2",
    strokeWidth: "5",
    strokeLinecap: "round"
  }), /*#__PURE__*/React.createElement("path", {
    ref: ref('eyeL'),
    className: "eyeL",
    fill: "#f2f2f2",
    stroke: "#f2f2f2",
    strokeWidth: "3.5",
    strokeLinejoin: "round"
  }), /*#__PURE__*/React.createElement("path", {
    ref: ref('eyeR'),
    className: "eyeR",
    fill: "#f2f2f2",
    stroke: "#f2f2f2",
    strokeWidth: "3.5",
    strokeLinejoin: "round"
  }), /*#__PURE__*/React.createElement("path", {
    ref: ref('mouth'),
    fill: "#000000",
    stroke: "#f2f2f2",
    strokeWidth: "4.5",
    strokeLinecap: "round",
    strokeLinejoin: "round"
  }), /*#__PURE__*/React.createElement("path", {
    ref: ref('tongue'),
    className: "tongue",
    fill: "#ff7d93",
    stroke: "#f2f2f2",
    strokeWidth: "2.2",
    strokeLinecap: "round",
    strokeLinejoin: "round",
    opacity: "0"
  }), /*#__PURE__*/React.createElement("path", {
    ref: ref('tongueLine'),
    className: "tongueline",
    fill: "none",
    stroke: "#7a2a38",
    strokeWidth: "1.6",
    strokeLinecap: "round",
    opacity: "0"
  }), /*#__PURE__*/React.createElement("path", {
    ref: ref('tear0'),
    className: "tear",
    fill: "#bfe8ff",
    stroke: "#eaf8ff",
    strokeWidth: "1.2",
    opacity: "0"
  }), /*#__PURE__*/React.createElement("path", {
    ref: ref('tear1'),
    className: "tear",
    fill: "#bfe8ff",
    stroke: "#eaf8ff",
    strokeWidth: "1.2",
    opacity: "0"
  }), /*#__PURE__*/React.createElement("path", {
    ref: ref('tear2'),
    className: "tear",
    fill: "#bfe8ff",
    stroke: "#eaf8ff",
    strokeWidth: "1.2",
    opacity: "0"
  }), /*#__PURE__*/React.createElement("path", {
    ref: ref('tear3'),
    className: "tear",
    fill: "#bfe8ff",
    stroke: "#eaf8ff",
    strokeWidth: "1.2",
    opacity: "0"
  })));
}

/* ════════════════════════════════════════════════════════════════
 * 8-1. 아이콘
 * ════════════════════════════════════════════════════════════════ */
const svgP = {
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.6,
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
  'aria-hidden': true
};
const Icon = {
  mic: on => /*#__PURE__*/React.createElement("svg", svgP, /*#__PURE__*/React.createElement("rect", {
    x: "9",
    y: "3",
    width: "6",
    height: "11",
    rx: "3"
  }), /*#__PURE__*/React.createElement("path", {
    d: "M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21"
  }), !on && /*#__PURE__*/React.createElement("path", {
    d: "M4 4l16 16"
  })),
  ear: on => /*#__PURE__*/React.createElement("svg", svgP, /*#__PURE__*/React.createElement("path", {
    d: "M4 15v-3a8 8 0 0 1 16 0v3"
  }), /*#__PURE__*/React.createElement("rect", {
    x: "3.5",
    y: "14",
    width: "4",
    height: "6.5",
    rx: "1.6"
  }), /*#__PURE__*/React.createElement("rect", {
    x: "16.5",
    y: "14",
    width: "4",
    height: "6.5",
    rx: "1.6"
  }), !on && /*#__PURE__*/React.createElement("path", {
    d: "M4 4l16 16"
  })),
  pen: /*#__PURE__*/React.createElement("svg", svgP, /*#__PURE__*/React.createElement("path", {
    d: "M5 19.5l1-3.6 9.8-9.8a1.8 1.8 0 0 1 2.6 2.6l-9.8 9.8z"
  }), /*#__PURE__*/React.createElement("path", {
    d: "M14.2 7.7l2.6 2.6"
  })),
  chat: /*#__PURE__*/React.createElement("svg", svgP, /*#__PURE__*/React.createElement("path", {
    d: "M20 12.6c0 3.6-3.6 6.4-8 6.4-.9 0-1.8-.1-2.6-.3L4.5 20l1.2-3.2C4.3 15.6 4 14.2 4 12.6 4 9 7.6 6.2 12 6.2s8 2.8 8 6.4z"
  }), /*#__PURE__*/React.createElement("path", {
    d: "M8.6 12.2h6.8"
  })),
  sliders: /*#__PURE__*/React.createElement("svg", svgP, /*#__PURE__*/React.createElement("path", {
    d: "M4 7h9M17 7h3M4 17h3M11 17h9"
  }), /*#__PURE__*/React.createElement("circle", {
    cx: "15",
    cy: "7",
    r: "2"
  }), /*#__PURE__*/React.createElement("circle", {
    cx: "9",
    cy: "17",
    r: "2"
  })),
  back: /*#__PURE__*/React.createElement("svg", svgP, /*#__PURE__*/React.createElement("path", {
    d: "M15 5l-7 7 7 7"
  })),
  dots: /*#__PURE__*/React.createElement("svg", svgP, /*#__PURE__*/React.createElement("circle", {
    cx: "6",
    cy: "12",
    r: ".9"
  }), /*#__PURE__*/React.createElement("circle", {
    cx: "12",
    cy: "12",
    r: ".9"
  }), /*#__PURE__*/React.createElement("circle", {
    cx: "18",
    cy: "12",
    r: ".9"
  })),
  exit: /*#__PURE__*/React.createElement("svg", svgP, /*#__PURE__*/React.createElement("path", {
    d: "M10 4H6.5A2.5 2.5 0 0 0 4 6.5v11A2.5 2.5 0 0 0 6.5 20H10"
  }), /*#__PURE__*/React.createElement("path", {
    d: "M15 16l4-4-4-4M19 12H9.5"
  }))
};
const STAMPS = [{
  e: '❤️',
  label: '좋아'
}, {
  e: '💢',
  label: '버럭'
}, {
  e: '💤',
  label: '졸려'
}, {
  e: '🔥',
  label: '불타올라'
}, {
  e: '👍',
  label: '최고'
}, {
  e: '😢',
  label: '눈물'
}];
const STAMP_SET = new Set(STAMPS.map(s => s.e));
/* 상대 얼굴은 중계(4~7Hz)로 띄엄띄엄 와도 흐르듯 보이게 천천히 따라갑니다 (P2P 15Hz일 때도 부드럽습니다) */
const REMOTE_SMOOTH = .45;

/* ── 손동작 (카메라 앞 손 모양 → 모두의 화면)
 *   같은 MediaPipe(tasks-vision)의 HandLandmarker 로 알아봅니다. 얼굴 인식이
 *   도는 같은 영상을 0.18초에 한 번 워커로 넘겨(VisionWorker) 메인 스레드는 막지 않습니다.
 *   워커를 못 쓰는 브라우저(iOS 16 이하 등)는 메인 스레드에서 0.3초에 한 번. */
const HANDS = {
  thumb: {
    e: '👍',
    label: '따봉'
  },
  v: {
    e: '✌️',
    label: '브이'
  },
  palm: {
    e: '👋',
    label: '손바닥 흔들기'
  },
  heart: {
    e: '🫰',
    label: '손하트'
  }
};
const HAND_LIST = ['thumb', 'v', 'palm', 'heart'];
const HAND_SET = new Set(HAND_LIST);
const HAND_MS = 2600; // 화면에 머무는 시간 (CSS wandOut 2.2초 + 여유)
const HAND_MODEL = 'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task';
/* ── 회사에서 쓰는 한 단어 상태 ──
 * 도크 위에 작게 늘어놓는 원클릭 토글. 누르면 내 PiP와 상대 큰 얼굴에 배지로 뜨고,
 * 다시 누르면 해제 / 다른 걸 누르면 바뀝니다. (자동 '자리비움'보다 이 수동 상태가 먼저 보입니다) */
const STATUSES = [{
  k: 'sneak',
  e: '🕵️',
  label: '루팡중'
}, {
  k: 'wc',
  e: '🚽',
  label: '화장실'
}, {
  k: 'meet',
  e: '💼',
  label: '미팅중'
}];
const STATUS_MAP = STATUSES.reduce((m, s) => {
  m[s.k] = s;
  return m;
}, {});
const AWAY_TAG = {
  k: 'away',
  e: '🐾',
  label: '자리비움'
};
const TESTS = [{
  k: 'blink',
  label: '눈깜빡',
  key: 'B'
}, {
  k: 'smile',
  label: '웃음',
  key: 'S'
}, {
  k: 'jaw',
  label: '입벌림',
  key: 'O'
}, {
  k: 'frown',
  label: '찡그림',
  key: 'F'
}, {
  k: 'tilt',
  label: '고개기울기',
  key: 'T'
}, {
  k: 'tongue',
  label: '메롱',
  key: 'M'
}, {
  k: 'wink',
  label: '윙크',
  key: 'W'
}];

/* ════════════════════════════════════════════════════════════════
 * 9. 공용 UI 조각
 * ════════════════════════════════════════════════════════════════ */
function MarkFace() {
  const sim = useMemo(() => new SimEngine(), []);
  const face = useRef({
    ...NEUTRAL
  });
  useEffect(() => {
    const id = setInterval(() => {
      face.current = sim.sample(performance.now(), null);
    }, 33);
    return () => clearInterval(id);
  }, []);
  return /*#__PURE__*/React.createElement("div", {
    className: "mark"
  }, /*#__PURE__*/React.createElement(Face, {
    getTarget: () => face.current
  }));
}

// 링크 + 비밀번호를 한 번에 복사. 실패하면 선택 가능한 텍스트 상자로 보여 줌.
function ShareButton({
  code,
  password,
  cta
}) {
  const [res, setRes] = useState(null);
  const [show, setShow] = useState(false);
  const ta = useRef(null);
  const share = async () => {
    const text = shareText(code, password);
    // 링크를 보내러 카톡 등으로 나가는 순간: 10분 유예가 '지금'부터 세지도록 방장 시각을 바로 남김
    const me = Srv.me();
    const r0 = Srv.room(code);
    if (me && (!r0 || r0.host === me)) hostBeat(me, code, true);
    const ok = await copyText(text);
    setRes({
      ok,
      text,
      id: rid(4)
    });
    setShow(!ok);
  };
  useEffect(() => {
    if (res && !res.ok && ta.current) {
      ta.current.focus();
      ta.current.select();
    }
  }, [res]);
  return /*#__PURE__*/React.createElement(React.Fragment, null, /*#__PURE__*/React.createElement("button", {
    className: cta ? 'btn on wide' : 'pill',
    onClick: share
  }, "\uB9C1\uD06C \uACF5\uC720\uD558\uAE30"), res && /*#__PURE__*/React.createElement("div", {
    className: "share-out"
  }, /*#__PURE__*/React.createElement("p", {
    className: "note",
    role: "status"
  }, res.ok ? '링크와 비밀번호를 함께 복사했어요.' : '클립보드에 복사하지 못했어요. 아래 글을 선택해서 복사해 주세요.', res.ok && !show && /*#__PURE__*/React.createElement(React.Fragment, null, " ", /*#__PURE__*/React.createElement("button", {
    className: "link",
    onClick: () => setShow(true)
  }, "\uBB38\uAD6C \uBCF4\uAE30"))), show && /*#__PURE__*/React.createElement("textarea", {
    ref: ta,
    id: "lf-share-text",
    className: "sharebox",
    readOnly: true,
    rows: 3,
    value: res.text,
    onFocus: e => e.target.select(),
    "aria-label": "\uACF5\uC720 \uBB38\uAD6C"
  })));
}
const REQ_LABEL = {
  pending: '대기',
  accepted: '수락',
  declined: '거절',
  ended: '해제'
};

/* 연결·동기화 상태 (비밀번호는 여기 보여 주지 않습니다) */
function LinkState() {
  useSrvTick(false);
  const [, tick] = useState(0);
  useEffect(() => {
    const id = setInterval(() => tick(x => x + 1), 1000);
    return () => clearInterval(id);
  }, []);
  const accts = Mine.list().map(id => Srv.account(id) || {
    id
  });
  const rooms = Srv.rooms();
  const reqs = Srv.requests();
  const friends = Object.keys(Srv.friendships());
  const since = Srv.at() ? Math.max(0, Math.round((now() - Srv.at()) / 1000)) : null;
  return /*#__PURE__*/React.createElement("div", {
    className: "simwrap"
  }, /*#__PURE__*/React.createElement("div", {
    className: "tbl"
  }, /*#__PURE__*/React.createElement("table", {
    className: "sim"
  }, /*#__PURE__*/React.createElement("caption", null, "\uB3D9\uAE30\uD654"), /*#__PURE__*/React.createElement("tbody", null, /*#__PURE__*/React.createElement("tr", null, /*#__PURE__*/React.createElement("td", null, "\uC0C1\uD0DC"), /*#__PURE__*/React.createElement("td", null, Srv.offline() ? '연결 끊김 · 다시 시도 중' : Srv.ready() ? '연결됨' : '기다리는 중')), /*#__PURE__*/React.createElement("tr", null, /*#__PURE__*/React.createElement("td", null, "\uB9C8\uC9C0\uB9C9 \uD655\uC778"), /*#__PURE__*/React.createElement("td", null, since == null ? '—' : since < 2 ? '방금' : since + '초 전')), /*#__PURE__*/React.createElement("tr", null, /*#__PURE__*/React.createElement("td", null, "\uC774 \uAE30\uAE30\uC758 \uACC4\uC815"), /*#__PURE__*/React.createElement("td", null, accts.length ? accts.map(a => a.id).join(', ') : '없음')), /*#__PURE__*/React.createElement("tr", null, /*#__PURE__*/React.createElement("td", null, "\uB0B4 \uBC29"), /*#__PURE__*/React.createElement("td", null, rooms.filter(r => r.host === Srv.me()).map(r => `${r.code} · ${(Array.isArray(r.guests) ? r.guests.length : r.guest ? 1 : 0) || 0}/3 입장`).join(', ') || '없음')), /*#__PURE__*/React.createElement("tr", null, /*#__PURE__*/React.createElement("td", null, "\uCE5C\uAD6C"), /*#__PURE__*/React.createElement("td", null, friends.length, "\uC30D \xB7 \uBC1B\uC740 \uC694\uCCAD ", reqs.filter(q => q.status === 'pending' && q.to === Srv.me()).length, "\uAC74"))))), /*#__PURE__*/React.createElement("p", {
    className: "note"
  }, "\uD45C\uC815\xB7\uC2A4\uD0EC\uD504\xB7\uBA54\uC2DC\uC9C0\uB294 \uAE30\uAE30\uB07C\uB9AC WebRTC\uB85C \uC9C1\uC811 \uC624\uAC00\uACE0, \uD68C\uC0AC\uB9DD\uCC98\uB7FC \uB9C9\uD788\uBA74 HTTPS(443) \uC911\uACC4\uB85C \uC790\uB3D9 \uC804\uD658\uB429\uB2C8\uB2E4(\uC74C\uC131\uC740 \uC9C1\uC811 \uC5F0\uACB0\uC77C \uB54C\uB9CC). \uC704 \uC22B\uC790\uB294 \uBC29\xB7\uCE5C\uAD6C \uC815\uBCF4\uB97C \uC11C\uBC84\uC640 \uB9DE\uCD98 \uC2DC\uAC01\uC774\uC5D0\uC694."));
}

/* 자리(seat) → Peer ID 열쇠: 0=guest, 1=guest2, 2=guest3 (방장은 host) */
const seatKeyOf = seat => Number(seat) === 0 || seat == null ? 'guest' : 'guest' + (Number(seat) + 1);
const roomGuests = r => r ? Array.isArray(r.guests) ? r.guests : r.guest ? [r.guest] : [] : [];
const OFFLINE_PART = {
  status: 'offline',
  mic: false,
  spk: false,
  speaking: 0,
  st: '',
  why: ''
};

/* 사람 한 명의 타일 (Zoom 갤러리식 2×2) — 얼굴·이름·상태·고정 이모지·한 줄이 그 사람 칸 안에 */
function GTile({
  id,
  isMe,
  p,
  tag,
  pin,
  note,
  hand,
  onDismiss,
  onKick,
  canKick,
  getTarget,
  getDim
}) {
  const cry = pin === '😢';
  const status = p ? p.status : 'offline';
  return /*#__PURE__*/React.createElement("div", {
    className: 'gtile' + (isMe ? ' me' : '') + (status === 'offline' ? ' off' : ''),
    "data-pid": id,
    "data-me": isMe ? '1' : '0'
  }, /*#__PURE__*/React.createElement("div", {
    className: "gface"
  }, /*#__PURE__*/React.createElement(Face, {
    className: "tileface",
    getTarget: getTarget,
    getDim: getDim,
    startClosed: true,
    cry: cry,
    smooth: isMe ? 1 : REMOTE_SMOOTH
  })), /*#__PURE__*/React.createElement("div", {
    className: "ghead"
  }, /*#__PURE__*/React.createElement("span", {
    className: 'dot ' + (status === 'online' ? 'online' : status === 'away' ? 'away' : 'offline')
  }), /*#__PURE__*/React.createElement("span", {
    className: "gnm"
  }, isMe ? '나' : id), p && p.mic && /*#__PURE__*/React.createElement("span", {
    className: "pmic"
  }, Icon.mic(true)), p && p.mic && p.speaking > .14 && /*#__PURE__*/React.createElement("span", {
    className: "bars",
    "aria-hidden": "true"
  }, /*#__PURE__*/React.createElement("i", null), /*#__PURE__*/React.createElement("i", null), /*#__PURE__*/React.createElement("i", null)), canKick && /*#__PURE__*/React.createElement("button", {
    className: "gkick",
    onClick: onKick,
    "aria-label": `${id} 님 내보내기`
  }, "\xD7")), pin && /*#__PURE__*/React.createElement("div", {
    className: "gpin",
    role: "img",
    "aria-label": `${isMe ? '내가' : id + ' 님이'} 고정한 ${pin}`
  }, pin), hand && /*#__PURE__*/React.createElement("div", {
    key: 'h' + hand.t,
    className: "gwand",
    role: "img",
    "aria-label": `${isMe ? '나' : id} · ${HANDS[hand.g].label}`
  }, HANDS[hand.g].e), tag && /*#__PURE__*/React.createElement("div", {
    className: 'gtag' + (tag.k === 'away' ? ' away' : ''),
    role: "img",
    "aria-label": `${isMe ? '나' : id} · ${tag.label}`
  }, /*#__PURE__*/React.createElement("span", {
    className: "te"
  }, tag.e), /*#__PURE__*/React.createElement("span", {
    className: "tl"
  }, tag.label)), status === 'offline' && /*#__PURE__*/React.createElement("div", {
    className: "goff"
  }, "\uC5F0\uACB0 \uC911\u2026"), note && /*#__PURE__*/React.createElement("div", {
    className: "gnote"
  }, /*#__PURE__*/React.createElement("p", {
    className: "tx"
  }, note.text), /*#__PURE__*/React.createElement("button", {
    className: "down",
    onClick: onDismiss,
    "aria-label": "\uBA54\uC2DC\uC9C0 \uB0B4\uB9AC\uAE30"
  }, "\xD7")));
}

/* ── 대화 패널 크기 조절 (랩탑·데스크톱) ──
 * 오른쪽 대화 패널의 왼쪽 경계(너비)·아래 경계(높이)·왼쪽 아래 모서리(둘 다)를 끌어 크기를 바꿉니다.
 * 고른 크기는 localStorage에 남겨 새로고침하거나 닫았다 열어도 유지하고,
 * 창이 작아지면 저장값은 그대로 두고 화면에 보이는 크기만 뷰포트 안으로 줄입니다. */
const CHAT_MIN_W = 260;
const CHAT_MIN_H = 240;
const CHAT_W_KEY = 'lf.test.chatw';
const CHAT_H_KEY = 'lf.test.chath';

/* ── 대화 로그 저장 (방마다 localStorage) ──
 * 같은 방이면 방을 나갔다 다시 들어와도(새 창·새로고침·앱을 다시 열어도) 대화가 남아 있게
 * 방 식별자별로 localStorage에 저장합니다. 최근 CHATLOG_MAX개만 남깁니다.
 * 같은 브라우저에서 두 사람(방장·손님)이 각자 창을 열어도 서로의 로그가 섞이지 않게
 * 신원별로 한 겹 더 나눕니다. 손님은 나갔다 들어오면 입장권 id가 새로 발급되므로,
 * 이 기기에서 그 방에 처음 들어온 신원을 기억해 두고 저장 키로 씁니다. */
const CHATLOG_MAX = 300;
const CHATWHO_KEY = ch => 'lf.test.chatwho.' + ch;
const chatLogWho = (ch, me) => {
  if (!me) return 'anon';
  if (ch.slice(0, 2) !== 'r-') return me; // 친구 1:1은 계정 id 그대로
  const seen = store.get(CHATWHO_KEY(ch));
  return typeof seen === 'string' && seen ? seen : me;
};
const chatLogKey = (ch, who) => 'lf.test.chatlog.' + ch + (who ? '.' + who : '');
const chatLogClean = v => !Array.isArray(v) ? [] : v.filter(m => m && typeof m.text === 'string' && m.text.trim()).slice(-CHATLOG_MAX);
const chatLogSave = (ch, who, list) => {
  if (!ch) return;
  try {
    // 이 기기에서 그 방에 처음 들어온 신원을 기억 (손님은 다시 들어오면 id가 바뀜)
    if (who && ch.slice(0, 2) === 'r-' && !store.get(CHATWHO_KEY(ch))) store.set(CHATWHO_KEY(ch), who);
    store.set(chatLogKey(ch, who), (Array.isArray(list) ? list : []).slice(-CHATLOG_MAX));
  } catch (e) {}
};
const chatLogLoad = (ch, who) => {
  if (!ch) return [];
  const saved = chatLogClean(store.get(chatLogKey(ch, who)));
  if (saved.length) return saved;
  // 이전 빌드에서 이 탭에만 남던 로그(sessionStorage)는 한 번 옮겨 옵니다
  let old = [];
  try {
    old = chatLogClean(JSON.parse(sessionStorage.getItem('lf.test.chat.' + ch) || '[]'));
    if (old.length) {
      chatLogSave(ch, who, old);
      sessionStorage.removeItem('lf.test.chat.' + ch);
    }
  } catch (e) {}
  return old;
};
const chatDesk = () => {
  try {
    return window.matchMedia('(min-width: 720px)').matches;
  } catch (e) {
    return (window.innerWidth || 0) >= 720;
  }
};
const chatMaxW = () => Math.max(CHAT_MIN_W, Math.min(680, Math.floor((window.innerWidth || 1024) * 0.6)));
const chatMaxH = () => Math.max(CHAT_MIN_H, Math.floor((window.innerHeight || 800) - 24));

/* ════════════════════════════════════════════════════════════════
 * 10. 메인 화면 (표정 통화) — conn: { kind:'friend', peer } | { kind:'room', code, role:'host'|'guest', ticket, seat }
 *   · 2명(1:1)은 지금까지처럼 상대 큰 얼굴 + 내 구석 PiP
 *   · 3~4명이면 Zoom 갤러리처럼 2×2 타일 (사람마다 얼굴·상태·말풍선·이모지)
 * ════════════════════════════════════════════════════════════════ */
function Main({
  me,
  conn,
  isAccount,
  onExit,
  onSettings,
  onSwitchFriend
}) {
  markT('main');
  const isRoom = conn.kind === 'room';
  const isHost = isRoom && conn.role === 'host';
  const channel = channelOf(me, conn);
  const boardKey = 'lf.v2.board.' + channel + '.' + me; // 내가 올린 고정 이모지·한 줄 (새로고침해도 유지)
  const chatWho = chatLogWho(channel, me);
  const [prefs, setPrefsState] = useState(() => ({
    autoSim: true,
    cam: true,
    view: 'partner',
    ...(store.get(KEYS.prefs) || {})
  }));
  const setPrefs = patch => setPrefsState(p => {
    const n = {
      ...p,
      ...patch
    };
    store.set(KEYS.prefs, n);
    return n;
  });

  /* ── 사람마다의 상태(표정·접속·회사 상태·고정 이모지·한 줄) ── */
  const partsRef = useRef({});
  const [, setPver] = useState(0);
  const bump = useCallback(() => setPver(x => x + 1), []);
  const blankPart = id => ({
    id,
    expr: {
      ...NEUTRAL
    },
    status: 'offline',
    lastSeen: 0,
    mic: false,
    spk: false,
    speaking: 0,
    st: '',
    why: '',
    seat: '',
    acct: null,
    greeted: false,
    board: {
      pin: null,
      pinAt: -1,
      note: null,
      noteAt: -1,
      dismissed: null
    },
    hand: null
  });
  const partOf = useCallback(id => {
    if (!id) return null;
    let p = partsRef.current[id];
    if (!p) {
      p = blankPart(id);
      partsRef.current[id] = p;
    }
    return p;
  }, []);
  const [srvTick, setSrvTick] = useState(0);
  const [track, setTrack] = useState({
    mode: 'sim',
    note: '시뮬레이션 모드'
  });
  const [camFace, setCamFace] = useState(false);
  const [myAway, setMyAway] = useState(false);
  const [myStatus, setMyStatus] = useState(() => {
    const k = sstore.get('lf.v2.mystat', '');
    return STATUS_MAP[k] ? k : '';
  });
  const myBoard = useRef(null);
  if (!myBoard.current) {
    const b = store.get(boardKey) || {};
    const n = b.note && typeof b.note.text === 'string' && b.note.text.trim() ? {
      id: String(b.note.id || rid(8)),
      text: b.note.text.trim().slice(0, 60)
    } : null;
    myBoard.current = {
      pin: STAMP_SET.has(b.pin) ? b.pin : null,
      pinAt: +b.pinAt || 0,
      note: n,
      noteAt: +b.noteAt || 0
    };
  }
  const [myPin, setMyPin] = useState(() => myBoard.current.pin);
  const [myNote, setMyNote] = useState(() => myBoard.current.note);
  const [ghost, setGhost] = useState(false);
  const [exitAsk, setExitAsk] = useState(false);
  const [flies, setFlies] = useState([]);
  const [myHand, setMyHand] = useState(null);
  const handTimers = useRef({});
  const myHandTimer = useRef(0);
  const [whisper, setWhisper] = useState(null);
  const [composing, setComposing] = useState(false);
  const [draft, setDraft] = useState('');
  /* ── 대화 로그 (테스트 빌드 추가 기능) ──
   * 주고받은 말은 모두 chatLog에 쌓고, 얼굴 위에는 기존처럼 각자의 '마지막 말'만 띄웁니다.
   * 대화창 버튼(도크 오른쪽 말풍선)으로 옆 패널(데스크톱) · 아래 시트(휴대폰)를 열고 닫습니다.
   * 방에 들어오는 순간 그 방에 쌓아 둔 로그(localStorage)를 그대로 불러옵니다. */
  const [chatLog, setChatLog] = useState(() => chatLogLoad(channel, chatWho));
  const chatLogCh = useRef(channel); // 지금 화면의 로그가 어느 방 것인지
  const [chatOpen, setChatOpen] = useState(false);
  const [chatUnread, setChatUnread] = useState(0);
  const [chatDraft, setChatDraft] = useState('');
  const chatOpenRef = useRef(false);
  chatOpenRef.current = chatOpen;
  const chatEnd = useRef(null);
  const chatInput = useRef(null);
  /* 방을 옮기면 그 방의 저장된 로그로 갈아 끼웁니다 (처음 들어올 때는 위 초기값이 이미 그 방의 로그) */
  useEffect(() => {
    if (chatLogCh.current === channel) return;
    chatLogCh.current = channel;
    setChatLog(chatLogLoad(channel, chatLogWho(channel, me)));
    setChatUnread(0);
    setChatDraft('');
  }, [channel, me]);
  const pushChat = (from, text, at, mine) => {
    const t = String(text || '').trim();
    if (!t) return;
    setChatLog(list => {
      const next = list.concat({
        id: rid(10),
        from: from || '',
        text: t,
        at: at || now(),
        mine: !!mine
      }).slice(-CHATLOG_MAX);
      // 지금 화면의 방 로그만 저장합니다 (방을 막 옮긴 순간 다른 방 로그를 덮어쓰지 않게)
      if (chatLogCh.current === channel) chatLogSave(channel, chatWho, next);
      return next;
    });
    if (!mine && !chatOpenRef.current) setChatUnread(n => n + 1);
  };
  const openChat = () => {
    setChatOpen(true);
    setChatUnread(0);
    setComposing(false);
  };
  const closeChat = () => setChatOpen(false);
  /* ── 대화 패널 크기 조절 (너비 --chatw · 높이 --chath) ── */
  const chatPanelEl = useRef(null);
  const chatDrag = useRef(null);
  const chatSize = useRef({
    w: 0,
    h: 0
  });
  const chatSizeApply = () => {
    const root = document.documentElement.style;
    const w = chatSize.current.w,
      h = chatSize.current.h;
    if (w) root.setProperty('--chatw', Math.round(Math.min(w, chatMaxW())) + 'px');
    if (h) root.setProperty('--chath', Math.round(Math.min(h, chatMaxH())) + 'px');
  };
  const chatSizeSave = () => {
    if (chatSize.current.w) store.set(CHAT_W_KEY, Math.round(chatSize.current.w));
    if (chatSize.current.h) store.set(CHAT_H_KEY, Math.round(chatSize.current.h));
  };
  useEffect(() => {
    const w = Number(store.get(CHAT_W_KEY, 0)) || 0;
    const h = Number(store.get(CHAT_H_KEY, 0)) || 0;
    chatSize.current = {
      w: w ? Math.max(CHAT_MIN_W, Math.min(chatMaxW(), w)) : 0,
      h: h ? Math.max(CHAT_MIN_H, Math.min(chatMaxH(), h)) : 0
    };
    chatSizeApply();
    const onWin = () => chatSizeApply();
    window.addEventListener('resize', onWin);
    window.addEventListener('orientationchange', onWin);
    return () => {
      window.removeEventListener('resize', onWin);
      window.removeEventListener('orientationchange', onWin);
      document.body.classList.remove('chat-resizing');
      document.body.style.cursor = '';
    };
  }, []);
  const chatRzCursor = axis => axis === 'h' ? 'row-resize' : axis === 'c' ? 'nesw-resize' : 'col-resize';
  const chatRzDown = axis => e => {
    if (!chatDesk() || !chatPanelEl.current) return;
    if (e.button != null && e.button !== 0) return;
    const r = chatPanelEl.current.getBoundingClientRect();
    chatDrag.current = {
      axis,
      key: e.pointerId,
      x: e.clientX,
      y: e.clientY,
      w: r.width,
      h: r.height
    };
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch (x) {}
    try {
      e.currentTarget.focus({
        preventScroll: true
      });
    } catch (x) {}
    document.body.classList.add('chat-resizing');
    document.body.style.cursor = chatRzCursor(axis);
    e.preventDefault();
  };
  const chatRzMove = e => {
    const d = chatDrag.current;
    if (!d || d.key !== e.pointerId) return;
    const root = document.documentElement.style;
    if (d.axis !== 'h') {
      const w = Math.max(CHAT_MIN_W, Math.min(chatMaxW(), d.w + (d.x - e.clientX)));
      chatSize.current.w = w;
      root.setProperty('--chatw', Math.round(w) + 'px');
    }
    if (d.axis !== 'w') {
      const h = Math.max(CHAT_MIN_H, Math.min(chatMaxH(), d.h + (e.clientY - d.y)));
      chatSize.current.h = h;
      root.setProperty('--chath', Math.round(h) + 'px');
    }
  };
  const chatRzUp = e => {
    const d = chatDrag.current;
    if (!d || d.key !== e.pointerId) return;
    chatDrag.current = null;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch (x) {}
    document.body.classList.remove('chat-resizing');
    document.body.style.cursor = '';
    chatSizeApply();
    chatSizeSave();
  };
  const chatRzKey = axis => e => {
    const step = e.shiftKey ? 48 : 16;
    const root = document.documentElement.style;
    const el = chatPanelEl.current;
    let used = false;
    if (axis !== 'h' && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
      const cur = chatSize.current.w || (el ? el.getBoundingClientRect().width : 340);
      const w = Math.max(CHAT_MIN_W, Math.min(chatMaxW(), cur + (e.key === 'ArrowLeft' ? step : -step)));
      chatSize.current.w = w;
      root.setProperty('--chatw', Math.round(w) + 'px');
      used = true;
    }
    if (axis !== 'w' && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
      const cur = chatSize.current.h || (el ? el.getBoundingClientRect().height : 600);
      const h = Math.max(CHAT_MIN_H, Math.min(chatMaxH(), cur + (e.key === 'ArrowDown' ? step : -step)));
      chatSize.current.h = h;
      root.setProperty('--chath', Math.round(h) + 'px');
      used = true;
    }
    if (used) {
      chatSizeSave();
      e.preventDefault();
    }
  };
  const chatRzReset = axis => () => {
    const root = document.documentElement.style;
    if (axis !== 'h') {
      chatSize.current.w = 0;
      store.del(CHAT_W_KEY);
      root.removeProperty('--chatw');
    }
    if (axis !== 'w') {
      chatSize.current.h = 0;
      store.del(CHAT_H_KEY);
      root.removeProperty('--chath');
    }
  };
  const [panel, setPanel] = useState(false);
  const [menu, setMenu] = useState(false);
  const [confirmLeave, setConfirmLeave] = useState(false);
  const [showSim, setShowSim] = useState(false);
  const [pressing, setPressing] = useState(false);
  const [idle, setIdle] = useState(false);
  const [mic, setMic] = useState(false);
  const [spk, setSpk] = useState(false);
  const [micNote, setMicNote] = useState('');
  const [micLevel, setMicLevel] = useState(0);
  const [wake, setWake] = useState(false);
  const [wakeNote, setWakeNote] = useState('');
  const [booted, setBooted] = useState(false);
  const [link, setLink] = useState({
    transport: 'idle'
  });
  const tr = useRef(null);
  const sim = useRef(null);
  if (!sim.current) sim.current = new SimEngine();
  const cam = useRef(null);
  if (!cam.current) cam.current = new CameraTracker();
  const meter = useRef(null);
  if (!meter.current) meter.current = new MicMeter();
  const spkHinted = useRef(false);
  const meExpr = useRef({
    ...NEUTRAL
  });
  const awayRef = useRef(false);
  const stRef = useRef(myStatus);
  const camStart = useRef(0);
  const candAt = useRef(now());
  const leaving = useRef(false);
  const legacyT = useRef(0);
  const live = useRef({});
  live.current = {
    mic,
    spk,
    view: prefs.view,
    autoSim: prefs.autoSim,
    panel,
    menu,
    composing,
    chatOpen,
    exitAsk
  };
  const inputRef = useRef(null);
  const bubRef = useRef(null);
  const wakeLock = useRef(null);
  const lp = useRef(0);
  const audio = useRef(null);
  const loadTried = useRef(false);
  const hostLoadAt = useRef(0);
  const exited = useRef(false);
  const boardSig = useRef('');

  /* ── 방 참가자 (서버 기록 + 이미 인사한 사람) ── */
  const roomNow = isRoom ? Srv.room(conn.code) : null;
  const gsNow = isRoom ? roomGuests(roomNow) : [];
  const myInfo = isRoom && !isHost ? gsNow.find(g => g.id === me) || gsNow.find(g => conn.ticket && g.ticket === conn.ticket) : null;
  const mySeat = isHost ? 'host' : myInfo ? seatKeyOf(myInfo.seat) : conn.seat != null ? seatKeyOf(conn.seat) : 'guest';
  const others = (() => {
    if (!isRoom) return conn.peer ? [{
      id: conn.peer,
      key: conn.peer
    }] : [];
    const out = [];
    const hostId = roomNow && roomNow.host || conn.host || null;
    if (!isHost && hostId) out.push({
      id: hostId,
      key: 'host'
    });
    for (const g of gsNow) if (g.id !== me) out.push({
      id: g.id,
      key: seatKeyOf(g.seat)
    });
    for (const id of Object.keys(partsRef.current)) {
      if (id === me || out.some(x => x.id === id)) continue;
      const pt = partsRef.current[id];
      // 서버 목록에 아직 없는 사람은 '지금 인사하고 있는 사람'만 (나간 사람의 칸이 남지 않게)
      if (pt && pt.seat && pt.status !== 'offline') out.push({
        id,
        key: pt.seat
      });
    }
    return out;
  })();
  const othersKey = others.map(o => o.id + ':' + o.key).join(',');
  const isGroup = others.length >= 2;
  const peer = others.length ? others[0].id : null; // 1:1 화면의 '상대'
  const othersRef = useRef(others);
  othersRef.current = others;
  const P = peer ? partOf(peer) : null;
  const exit = reason => {
    if (exited.current) return;
    exited.current = true;
    try {
      window.__lastExit = {
        reason,
        at: now(),
        peer,
        conn: {
          ...conn
        },
        friend: conn.kind === 'friend' ? Srv.friendState(me, conn.peer) : null,
        ready: Srv.ready()
      };
    } catch (e) {}
    if (/^(left|deleted|room-gone|kicked|unfriended)$/.test(reason)) store.del(boardKey);
    onExit(reason);
  };
  const boardOut = () => {
    const B = myBoard.current;
    return {
      pin: B.pin,
      pinAt: B.pinAt,
      note: B.note,
      noteAt: B.noteAt
    };
  };
  // presence마다 내 고정 보드를 함께 실어, 새로 들어오거나 새로고침한 사람도 곧바로 같은 상태를 봄
  const presence = hello => ({
    state: document.hidden || awayRef.current ? 'away' : 'online',
    why: document.hidden ? 'hidden' : awayRef.current ? 'face' : '',
    st: stRef.current,
    // 회사 상태(루팡중·화장실·미팅중)
    mic: live.current.mic,
    spk: live.current.spk,
    hello: !!hello,
    acct: !!isAccount,
    board: boardOut(),
    seat: mySeat,
    ...(conn.role === 'guest' ? {
      tk: conn.ticket
    } : {})
  });
  /* ── 상대 소리: 사람마다 <audio> 하나씩 (단톡방에서도 모두 들리게) ── */
  const audioBlocked = useRef(false);
  const audioEls = useRef(new Map()); // 참가자 id → <audio>
  const audioBox = useRef(null); // 두 번째 사람부터 붙이는 숨은 그릇
  const playEl = el => {
    if (!el) return;
    try {
      const pl = el.play();
      if (pl && pl.catch) pl.catch(e => {
        if (e && e.name === 'NotAllowedError') audioBlocked.current = true;
      });
    } catch (e) {}
  };
  const playAudio = () => {
    for (const el of audioEls.current.values()) playEl(el);
    if (audioEls.current.size === 0) playEl(audio.current);
  };
  const muteAll = on => {
    for (const el of audioEls.current.values()) el.muted = on;
    if (audio.current) audio.current.muted = on;
  };
  const attachAudio = useCallback((stream, from) => {
    if (!stream) return;
    const mine = meter.current && meter.current.stream;
    if (mine && (stream === mine || stream.id === mine.id)) return; // 내 마이크는 절대 내 스피커로 보내지 않음 (에코)
    const key = from || 'peer';
    let el = audioEls.current.get(key);
    if (!el) {
      // 첫 상대는 화면에 있는 <audio> 를 쓰고, 더 있으면 하나씩 만들어 붙입니다.
      el = audioEls.current.size === 0 && audio.current ? audio.current : null;
      if (!el) {
        try {
          el = document.createElement('audio');
          el.className = 'hidden-audio';
          el.autoplay = true;
          el.setAttribute('playsinline', '');
          el.setAttribute('aria-hidden', 'true');
          (audioBox.current || document.body).appendChild(el);
        } catch (e) {
          return;
        }
      }
      audioEls.current.set(key, el);
    }
    try {
      if (el.srcObject !== stream) el.srcObject = stream;
      // 내 마이크가 켜져 있으면(곧 통화 중) 받은 소리도 함께 틉니다 — 한쪽만 들리는 일을 막음
      if (!live.current.spk && live.current.mic) {
        try {
          setSpk(true);
        } catch (e) {}
        live.current.spk = true;
        audioBlocked.current = false;
        for (const other of audioEls.current.values()) other.muted = false;
        if (audio.current) audio.current.muted = false;
      }
      el.muted = !live.current.spk;
      playEl(el);
    } catch (e) {}
  }, []);
  const clearAudio = () => {
    for (const [k, el] of audioEls.current.entries()) {
      try {
        el.srcObject = null;
      } catch (e) {}
      if (el !== audio.current && el.parentNode) {
        try {
          el.parentNode.removeChild(el);
        } catch (e) {}
      }
      audioEls.current.delete(k);
    }
  };
  const showWhisper = useCallback((text, kind = 'sys') => {
    try {
      const w = window.__lfWhisperLog = window.__lfWhisperLog || [];
      w.push({
        t: now(),
        kind,
        text
      });
      if (w.length > 12) w.shift();
    } catch (e) {}
    setWhisper({
      id: rid(),
      text,
      kind,
      dur: kind === 'sent' ? 1500 : 3000
    });
  }, []);

  /* ── 고정 보드(이모지·한 줄): 올린 사람이 내릴 때까지 모두에게 그대로 ── */
  const saveBoard = () => {
    store.set(boardKey, myBoard.current);
    boardSig.current = JSON.stringify([myBoard.current.pinAt, myBoard.current.noteAt]);
  };
  const setPin = e => {
    const B = myBoard.current;
    B.pin = e;
    B.pinAt = Math.max(now(), B.pinAt + 1);
    saveBoard();
    setMyPin(e);
    tr.current && tr.current.send('pin', {
      e,
      at: B.pinAt
    });
  };
  const setNote = note => {
    const B = myBoard.current;
    B.note = note;
    B.noteAt = Math.max(now(), B.noteAt + 1);
    saveBoard();
    setMyNote(note);
    tr.current && tr.current.send('note', {
      note,
      at: B.noteAt
    });
  };
  // 받은 보드: 그 사람 시계 기준 at이 더 새것일 때만 반영 (중계 묶음 순서가 바뀌어도 되돌아가지 않게)
  const applyBoard = (id, b) => {
    const pt = partOf(id);
    if (!pt || !b || typeof b !== 'object') return;
    const B = pt.board;
    let changed = false;
    if (typeof b.pinAt === 'number' && b.pinAt > B.pinAt) {
      B.pinAt = b.pinAt;
      B.pin = STAMP_SET.has(b.pin) ? b.pin : null;
      changed = true;
    }
    if (typeof b.noteAt === 'number' && b.noteAt > B.noteAt) {
      B.noteAt = b.noteAt;
      const n = b.note && typeof b.note.text === 'string' && b.note.text.trim() ? {
        id: String(b.note.id || ''),
        text: b.note.text.trim().slice(0, 80)
      } : null;
      B.note = n && n.id !== B.dismissed ? n : null;
      changed = true;
    }
    if (changed) bump();
  };
  const legacyPin = (id, e) => {
    const pt = partOf(id);
    pt.board.pin = e;
    bump();
    clearTimeout(legacyT.current);
    legacyT.current = setTimeout(() => {
      if (pt.board.pinAt < 0 && pt.board.pin === e) {
        pt.board.pin = null;
        bump();
      }
    }, 2500);
  };

  /* ── 손동작: 보낸 사람은 바로 내 화면에도, 받는 쪽은 그 사람 칸에 2.6초 ── */
  const showHand = useCallback((id, g) => {
    if (!HAND_SET.has(g)) return;
    const pt = partOf(id);
    const at = now();
    pt.hand = {
      g,
      t: at
    };
    bump();
    clearTimeout(handTimers.current[id]);
    handTimers.current[id] = setTimeout(() => {
      if (pt.hand && pt.hand.t === at) {
        pt.hand = null;
        bump();
      }
    }, HAND_MS);
  }, []);
  const sendHand = g => {
    if (!HAND_SET.has(g)) return;
    const at = now();
    setMyHand({
      g,
      t: at
    });
    clearTimeout(myHandTimer.current);
    myHandTimer.current = setTimeout(() => setMyHand(h => h && h.t === at ? null : h), HAND_MS);
    tr.current && tr.current.send('hand', {
      g,
      at
    });
  };
  const sendHandRef = useRef(sendHand);
  sendHandRef.current = sendHand;

  /* ── 접속 상태 ── */
  const markSeen = (id, state) => {
    const pt = partOf(id);
    const prev = pt.status;
    pt.lastSeen = now();
    if (state && state !== prev) {
      pt.status = state;
      bump();
      if (prev === 'offline') {
        markT('online');
        if (isGroup || isRoom) showWhisper(`${id} 님이 이어졌어요`, 'sys');
      }
    }
  };

  /* ── 수신 ── */
  const onMsg = m => {
    const p = m.payload || {};
    const from = m.from;
    if (!from || from === me) return;
    if (isRoom) {
      // 처음 보는 사람이라도 인사(hello/presence)는 받아들여 참가자로 등록합니다. 표정·이모지·글은 이미 아는 사람 것만.
      const known = m.type === 'hello' || m.type === 'presence' || others.some(o => o.id === from) || !!p.seat;
      if (!known) return;
    } else if (from !== conn.peer) return;
    const pt = partOf(from);
    if (p.seat) pt.seat = p.seat;
    switch (m.type) {
      case 'hello':
        markSeen(from, 'online');
        tr.current && tr.current.sendPresence(presence(true));
        break;
      case 'presence':
        {
          if (p.acct != null) pt.acct = !!p.acct;
          markSeen(from, p.state === 'away' ? 'away' : 'online');
          const st = STATUS_MAP[p.st] ? p.st : '';
          const why = p.state === 'away' ? p.why === 'face' ? 'face' : 'hidden' : '';
          if (pt.mic !== !!p.mic || pt.spk !== !!p.spk || pt.st !== st || pt.why !== why) {
            const micOn = !!p.mic && !pt.mic;
            pt.mic = !!p.mic;
            pt.spk = !!p.spk;
            pt.st = st;
            pt.why = why;
            if (!pt.mic) pt.speaking = 0;
            bump();
            // 상대가 마이크를 켰는데 내 스피커가 꺼져 있으면 한 번만 알려 줌 (소리가 한쪽만 들리는 일 방지)
            if (micOn && !live.current.spk && !spkHinted.current) {
              spkHinted.current = true;
              showWhisper(`${from} 님이 마이크를 켰어요 · 귀 아이콘으로 소리 켜기`, 'sys');
            }
          }
          applyBoard(from, p.board);
          if (p.hello) tr.current && tr.current.sendPresence(presence(false));
          break;
        }
      case 'expr':
        {
          // 중계는 두 갈래로 동시에 보낼 수 있어 순서가 뒤집혀 도착할 때가 있습니다.
          // 늦게 온 옛 표정으로 얼굴이 되돌아가지 않게 보낸 시각으로 걸러 냅니다.
          const ts = +m.ts || 0;
          if (pt.exprTs && ts && ts < pt.exprTs) {
            markSeen(from, null);
            break;
          }
          if (ts) pt.exprTs = ts;
          pt.expr = unpackExpr(m.payload);
          markSeen(from, pt.status === 'offline' ? 'online' : null);
          break;
        }
      case 'pin':
        markSeen(from, pt.status === 'offline' ? 'online' : null);
        applyBoard(from, {
          pin: p.e,
          pinAt: p.at
        });
        break;
      case 'note':
        {
          // 대화 로그: 같은 말이 두 길(P2P·중계)로 겹쳐 와도 한 번만 쌓이게 id로 거릅니다
          const nid = p.note && p.note.id ? String(p.note.id) : '';
          const ntx = p.note && typeof p.note.text === 'string' ? p.note.text.trim() : '';
          if (ntx && nid && nid !== pt.lastNote) {
            pt.lastNote = nid;
            pushChat(from, ntx, m.ts || now(), false);
          }
          markSeen(from, pt.status === 'offline' ? 'online' : null);
          applyBoard(from, {
            note: p.note,
            noteAt: p.at
          });
          break;
        }
      case 'note-down':
        {
          const B = myBoard.current;
          if (B.note && p.id && B.note.id === p.id) {
            setNote(null);
            showWhisper(`${from} 님이 내 메시지를 내렸어요`, 'sys');
          }
          break;
        }
      case 'hand':
        if (HAND_SET.has(p.g)) {
          markSeen(from, pt.status === 'offline' ? 'online' : null);
          showHand(from, p.g);
        }
        break;
      case 'emoji':
        // 이전 버전 앱
        if (STAMP_SET.has(p.emoji)) {
          markSeen(from, pt.status === 'offline' ? 'online' : null);
          legacyPin(from, p.emoji);
        }
        break;
      case 'msg':
        // 이전 버전 앱: 고정 메시지로 (받은 쪽에서 내리기)
        if (typeof p.text === 'string' && p.text.trim()) {
          const lid = 'v1-' + (m.ts || now());
          if (lid !== pt.lastNote) {
            pt.lastNote = lid;
            pushChat(from, p.text, m.ts || now(), false);
          }
          markSeen(from, pt.status === 'offline' ? 'online' : null);
          applyBoard(from, {
            note: {
              id: 'v1-' + (m.ts || now()),
              text: p.text
            },
            noteAt: pt.board.noteAt + 1
          });
        }
        break;
      case 'voice':
        {
          const lv = clamp(+p.level || 0);
          if (Math.abs(pt.speaking - lv) > .05) {
            pt.speaking = lv;
            bump();
          }
          break;
        }
      case 'bye':
        pt.status = 'offline';
        pt.mic = false;
        pt.speaking = 0;
        bump();
        showWhisper(`${from} 님이 나갔어요`, 'sys');
        if (isHost) setTimeout(() => {
          if (!exited.current) Srv.loadRoom(conn.code);
        }, 800);
        break;
      case 'kick':
        if (p.to === me || p.who === me) exit('kicked');
        break;
      default:
    }
  };
  const onMsgRef = useRef(onMsg);
  onMsgRef.current = onMsg;

  /* ── 서버 상태: 방이 닫힘·강퇴·자리 이동 ── */
  useEffect(() => Srv.subscribe(() => setSrvTick(t => t + 1)), []);
  useEffect(() => {
    if (conn.kind === 'friend') {
      if (Srv.friendState(me, conn.peer) === 'not') exit('unfriended');
      return;
    }
    if (leaving.current) return;
    if (Srv.isGone(conn.code)) {
      exit('room-gone');
      return;
    }
    const r0 = Srv.room(conn.code);
    if (!r0 && !loadTried.current) {
      loadTried.current = true;
      Srv.loadRoom(conn.code);
    }
    if (r0 && conn.role === 'host' && r0.host !== me) {
      exit('room-gone');
      return;
    }
    if (conn.role === 'guest' && Srv.ticketState(conn.code, conn.ticket) === 'no') {
      exit(Srv.movedFrom(conn.code, conn.ticket) ? 'moved' : 'kicked');
      return;
    }
  }, [srvTick]);

  /* ── 연결: 내 자리로 Peer 하나 + 사람마다 데이터 채널 (mesh) / 중계는 방 하나에 하나 ── */
  const seatKnown = !isRoom || isHost || !!myInfo || conn.seat != null;
  useEffect(() => {
    if (!seatKnown) return;
    const t = createTransport({
      selfId: me,
      peerId: null,
      channel,
      role: conn.role,
      seatKey: mySeat,
      targets: others,
      onStatus: st => {
        setLink(x => x.transport === st ? x : {
          ...x,
          transport: st
        });
        if (st === 'relay') setTimeout(() => {
          try {
            t.sendPresence(presence(true));
          } catch (e) {}
        }, 250);
      },
      onRemoteStream: (stream, from) => attachAudio(stream, from)
    });
    tr.current = t;
    // 이 화면이 새로 만들어지거나 자리가 바뀌어 전송 계층이 새로 생겨도, 켜 둔 마이크는 그대로 다시 걸어 줍니다
    if (live.current.mic && meter.current.stream) {
      try {
        t.setMic(meter.current.stream);
      } catch (e) {}
    }
    markT('transport');
    window.__lfDiag = () => ({
      myId: t.myId,
      open: !!(t.p2p && t.p2p.open),
      connPeers: t.connPeers,
      connOpen: !!(t.p2p && t.p2p.conns && t.p2p.conns.size),
      targets: [...(t.p2p ? t.p2p.targets.values() : [])],
      channel,
      role: conn.role,
      seat: mySeat,
      people: others.map(o => o.id + '/' + o.key),
      peerId: t.p2p && t.p2p.peer && t.p2p.peer.id,
      peerOpen: t.p2p && t.p2p.peer && t.p2p.peer.open,
      mode: t.mode,
      relayReady: !!(t.relay && t.relay.ready),
      relayTopic: t.relay && t.relay.topic,
      relayUuid: t.relay && t.relay.uuid,
      relayPub: t.relay && t.relay.pub,
      relayPaths: t.relay && t.relay.pathOk,
      p2pState: t.p2pState,
      relayState: t.relayState,
      rx: {
        ...t.rx
      },
      dials: t.p2p ? t.p2p.stats.dials.slice(-6) : [],
      errs: t.p2p ? t.p2p.stats.errs.slice(-6) : [],
      q: t.relay && t.relay.q.length,
      busy: t.relay && t.relay.busy,
      exprSeen: t.relay && t.relay.exprSeen,
      exprQueued: t.relay && t.relay.exprQueued,
      pubMs: t.relay && t.relay.lastPubMs,
      exprMs: RELAY_EXPR_MS
    });
    window.__lfTr = () => t; // 검증 스크립트가 전송 계층을 들여다볼 때 (?diag)
    window.__lfMicReason = e => micReason(e || {
      name: 'NotAllowedError'
    }); // 브라우저별 안내 문구 확인용
    /* 음성 상태 진단: 어느 방향으로 트랙이 나가고 들어오는지, 스피커(<audio>)가 실제로 재생 중인지 */
    window.__lfVoice = async () => {
      const pcs = [];
      const snap = async (c, tag) => {
        const pc = c && c.peerConnection;
        if (!pc) return {
          tag,
          pc: null
        };
        let inB = null,
          outB = null;
        try {
          const st = await pc.getStats();
          st.forEach(r => {
            if (r.type === 'inbound-rtp' && (r.kind === 'audio' || r.mediaType === 'audio')) inB = r.bytesReceived || 0;
            if (r.type === 'outbound-rtp' && (r.kind === 'audio' || r.mediaType === 'audio')) outB = r.bytesSent || 0;
          });
        } catch (e) {}
        const tr = x => x && {
          k: x.kind,
          en: x.enabled,
          st: x.readyState,
          muted: !!x.muted
        };
        return {
          tag,
          ice: pc.iceConnectionState,
          inB,
          outB,
          senders: pc.getSenders().filter(x => x.track).map(x => tr(x.track)),
          receivers: pc.getReceivers().filter(x => x.track).map(x => tr(x.track))
        };
      };
      for (const [pid, c] of t.p2p.outCalls) pcs.push(await snap(c, 'out:' + pid));
      for (const c of t.p2p.inCalls) pcs.push(await snap(c, 'in:' + c.peer));
      const els = [...audioEls.current.entries()].map(([id, el]) => ({
        id,
        paused: el.paused,
        muted: el.muted,
        tracks: el.srcObject ? el.srcObject.getAudioTracks().map(x => x.readyState) : []
      }));
      return {
        mode: t.mode,
        mic: live.current.mic,
        spk: live.current.spk,
        local: t.p2p.localStream ? t.p2p.localStream.getAudioTracks().map(x => ({
          st: x.readyState,
          en: x.enabled,
          muted: !!x.muted
        })) : null,
        meterAlive: meter.current.alive,
        meterLive: meter.current.live,
        conns: [...t.p2p.conns.keys()],
        targets: [...t.p2p.targets.values()],
        remoteAt: t.p2p.remoteAt || 0,
        remoteFrom: t.p2p.remoteFrom || null,
        speakers: els,
        calls: pcs
      };
    };
    const off = t.onReceive(m => onMsgRef.current(m));
    t.connect().then(() => {
      setLink(x => x.transport === 'connected' || x.transport === 'relay' ? x : {
        transport: 'ready'
      });
      t.sendPresence(presence(true));
    }).catch(e => setLink(x => x.transport === 'relay' ? x : {
      transport: 'error',
      note: e && (e.peerType || e.code) || 'peer-error'
    }));
    const bye = () => t.disconnect();
    window.addEventListener('pagehide', bye);
    const boot = setTimeout(() => setBooted(true), 1600);
    showWhisper(peer ? `${peer} 님에게 이어지는 중…` : isRoom ? '방을 열었어요 · 링크를 받은 사람을 기다리는 중' : '이어지는 중…', 'sys');
    return () => {
      clearTimeout(boot);
      off();
      window.removeEventListener('pagehide', bye);
      t.disconnect();
      tr.current = null;
      clearAudio();
    };
  }, [me, channel, seatKnown, mySeat]);

  /* 참가자가 늘거나 줄면 연결 대상 갱신 */
  useEffect(() => {
    if (!tr.current) return;
    tr.current.setTargets(others);
  }, [othersKey, link.transport]);

  /* ── 마이크 유지 ──
   * iOS는 통화가 오거나 다른 앱으로 잠깐 나가면 마이크 트랙을 스스로 끊습니다.
   * 전송 계층이 새로 생길 때도 소리가 빠지지 않도록 3초마다 살아 있는지 보고 다시 걸어 줍니다. */
  useEffect(() => {
    if (!mic) return;
    let busy = false;
    const keep = async () => {
      if (busy || document.hidden) return;
      busy = true;
      try {
        const m = meter.current;
        if (!m.alive) {
          await m.start();
          setMicLevel(0);
        }
        if (m.stream && tr.current) tr.current.setMic(m.stream);
      } catch (e) {
        setMic(false);
        setMicLevel(0);
        setMicNote(micReason(e));
      } finally {
        busy = false;
      }
    };
    const id = setInterval(keep, 3000);
    return () => clearInterval(id);
  }, [mic]);

  /* ── 손동작 엔진: 카메라가 알아본 손 모양을 바로 모두에게 ── */
  const handsOn = prefs.hands !== false;
  useEffect(() => {
    cam.current.onHand = g => sendHandRef.current(g);
    cam.current.handsEnabled = handsOn;
    if (handsOn && cam.current.running && !cam.current.handVia) cam.current._scheduleHands(600);
    return () => {
      cam.current.onHand = null;
    };
  }, [handsOn]);
  // 진단용 (검증 스크립트가 손 모델이 실제로 올라왔는지 봅니다)
  if (typeof window !== 'undefined') {
    window.__lfHands = () => ({
      on: cam.current.handsEnabled,
      ready: !!cam.current.handVia,
      running: cam.current.running,
      cam: track.mode,
      note: track.note,
      lastGesture: cam.current.lastGesture,
      cand: cam.current.cand,
      candN: cam.current.candN,
      palmSpan: +(cam.current.palmSpan || 0).toFixed(3),
      wave: !!cam.current.palmWave,
      sent: Object.keys(cam.current.fired || {}),
      faceMs: Math.round(cam.current.lastFaceMs || 0),
      det: cam.current.detCount || 0,
      load: !!cam.current.handsLoading,
      // 추론 위치: 'worker' 면 메인 스레드를 막지 않음. workerWhy = 워커를 접은 이유(있으면)
      handVia: cam.current.handVia,
      faceVia: cam.current.faceVia,
      handMs: Math.round(cam.current.lastHandMs || 0),
      faceEvery: Math.round(clamp((cam.current.faceCost || 0) * 2.2, FACE_MIN, FACE_MAX)),
      handEvery: cam.current.handVia === 'main' ? Math.round(clamp((cam.current.handCost || 0) * 4, HAND_EVERY_MAIN, 1500)) : HAND_EVERY,
      // 추출 확인: src 'video'|'grab', blank = 연속 까만 수(3 이상이면 손 추론 쉼), max = 최근 밝기(RGB 합 최댓값, 24 미만 = 까맘)
      probe: {
        src: cam.current.src,
        blank: cam.current.blankN,
        max: cam.current.lastMax
      },
      workerMode: cam.current.vw ? cam.current.vw.mode : '',
      workerWhy: cam.current.workerWhy || VW_BROKEN || ''
    });
  }

  /* ── 표정 엔진 (≈30Hz 계산, ≈15Hz 전송) ── */
  useEffect(() => {
    let lastSend = 0,
      lastVoice = 0;
    /* 보낸 간격(66ms) 사이에 스친 표정은 채널별 최댓값으로 모아 보냅니다.
     * 내 화면도 '방금 보낸 그 값'으로 그려서 내가 보는 내 모습과 남이 보는 내 모습이 같아집니다. */
    const hold = {};
    EXPR_KEYS.forEach(k => {
      hold[k] = 0;
    });
    const id = setInterval(() => {
      const t = performance.now();
      const c = cam.current;
      const base = c.running ? c.get() || CAM_NOFACE : null;
      sim.current.auto = live.current.autoSim;
      const e = sim.current.sample(t, base);
      for (const k of EXPR_KEYS) hold[k] = EXPR_PEAK.indexOf(k) >= 0 ? Math.max(hold[k], e[k] || 0) : e[k] || 0;
      meExpr.current = e;
      if (t - lastSend >= 66) {
        let anyOnline = false;
        for (const o of othersRef.current) {
          const pt = partsRef.current[o.id];
          if (pt && pt.status !== 'offline') {
            anyOnline = true;
            break;
          }
        }
        const frame = {
          ...e
        };
        for (const k of EXPR_KEYS) frame[k] = hold[k];
        if (tr.current && anyOnline) {
          tr.current.sendExpression(frame);
          meExpr.current = frame;
        }
        for (const k of EXPR_KEYS) hold[k] = e[k] || 0; // 다음 간격은 지금 값부터 쌓기
        lastSend = t;
      }
      if (live.current.mic && meter.current.live && t - lastVoice > 160) {
        const lv = meter.current.level();
        setMicLevel(lv);
        tr.current && tr.current.sendVoiceLevel(lv);
        lastVoice = t;
      }
    }, 33);
    return () => clearInterval(id);
  }, []);

  /* ── 하트비트 / 접속 판정 ── */
  useEffect(() => {
    const hb = setInterval(() => tr.current && tr.current.sendPresence(presence(false)), 2000);
    const chk = setInterval(() => {
      let changed = false;
      for (const o of others) {
        const pt = partsRef.current[o.id];
        if (!pt || pt.status === 'offline') continue;
        const limit = pt.status === 'away' ? 150000 : 6500;
        if (now() - pt.lastSeen > limit) {
          pt.status = 'offline';
          pt.mic = false;
          pt.speaking = 0;
          changed = true;
        }
      }
      if (changed) bump();
      // 방장: 서버 기록의 '유령 손님'(창을 닫고 소식이 끊긴 사람) 표시
      if (isRoom && isHost && peer && !isGroup) {
        const q = partOf(peer);
        const quiet = !!peer && q.status === 'offline' && now() - Math.max(candAt.current, q.lastSeen || 0) > 25000;
        setGhost(g => g === quiet ? g : quiet);
      }
    }, 1000);
    const faceChk = setInterval(() => {
      const c = cam.current;
      setCamFace(c.faceVisible);
      const pn = performance.now();
      let away = false;
      if (c.running) {
        if (c.lastFace) away = pn - c.lastFace > 2500;else {
          if (!camStart.current) camStart.current = pn;
          away = pn - camStart.current > 7000;
        }
      } else camStart.current = 0;
      if (away !== awayRef.current) setMyAway(away);
    }, 500);
    const onVis = () => {
      tr.current && tr.current.sendPresence(presence(false));
      if (!document.hidden && wakeLock.current === 'want') requestWake();
    };
    document.addEventListener('visibilitychange', onVis);
    return () => {
      clearInterval(hb);
      clearInterval(chk);
      clearInterval(faceChk);
      document.removeEventListener('visibilitychange', onVis);
    };
  }, [othersKey, isGroup, peer]);

  /* ── 방장: 방 기록을 가끔 새로 (새로 들어온 사람 자리 확인) ── */
  useEffect(() => {
    if (!isRoom || !isHost) return;
    const id = setInterval(() => {
      if (!exited.current && !Srv.goneWhy(conn.code)) Srv.loadRoom(conn.code);
    }, 20000);
    return () => clearInterval(id);
  }, []);

  /* ── 손님: 10초마다 하트비트 (서버의 손님 소식 갱신 + 방 확인) ── */
  useEffect(() => {
    if (!isRoom || conn.role !== 'guest') return;
    const check = () => {
      if (!document.hidden && !exited.current) Srv.guestBeat(conn.code, conn.ticket);
    };
    check();
    const id = setInterval(check, 10000);
    const onVis = () => {
      if (!document.hidden) check();
    };
    document.addEventListener('visibilitychange', onVis);
    return () => {
      clearInterval(id);
      document.removeEventListener('visibilitychange', onVis);
    };
  }, []);

  /* ── 아직 이어지기 전엔 인사(hello)를 자주 — 중계는 구독 전에 올라온 글을 못 받으므로 ── */
  useEffect(() => {
    const id = setInterval(() => {
      let quiet = false;
      for (const o of others) {
        const pt = partsRef.current[o.id];
        if (!pt || pt.status === 'offline') {
          quiet = true;
          break;
        }
      }
      if (tr.current && quiet) tr.current.sendPresence(presence(true));
    }, 900);
    return () => clearInterval(id);
  }, [othersKey]);

  /* ── 15초가 지나도 이어지지 않으면 망 안내 ── */
  useEffect(() => {
    const id = setTimeout(() => {
      if (exited.current || !peer) return;
      const m = tr.current && tr.current.mode;
      if (partsRef.current[peer] ? partsRef.current[peer].status === 'offline' : true) {
        if (m === 'none') showWhisper('연결이 늦어지고 있어요 · 잠시 뒤 중계로 다시 시도할게요', 'sys');
      }
    }, 15000);
    return () => clearTimeout(id);
  }, []);

  /* ── 중계로 이어졌을 때 한 번만 (회사망 안내) ── */
  const relayNoted = useRef('');
  useEffect(() => {
    if (!peer || !P || P.status !== 'online') return;
    const id = setTimeout(() => {
      if (!tr.current || tr.current.mode !== 'relay') return;
      if (relayNoted.current === peer) return;
      relayNoted.current = peer;
      showWhisper(`${peer} 님과 중계로 이어졌어요 · 표정·이모지·메시지가 오가고, 목소리는 직접 연결이 붙는 대로 전해져요`, 'sys');
    }, 4000);
    return () => clearTimeout(id);
  }, [P && P.status, peer]);

  /* ── 카메라 ── */
  const startCamera = async () => {
    setTrack({
      mode: 'loading',
      note: '카메라 확인 중'
    });
    try {
      await cam.current.start(note => setTrack({
        mode: 'loading',
        note
      }));
      setTrack({
        mode: 'camera',
        note: '카메라 · MediaPipe 표정 인식 중'
      });
      setPrefs({
        cam: true
      });
    } catch (err) {
      if (err && err.code === 'cancelled') return;
      cam.current.stop();
      setTrack({
        mode: 'sim',
        note: cameraReason(err)
      });
    }
  };
  const stopCamera = () => {
    cam.current.stop();
    setTrack({
      mode: 'sim',
      note: '카메라 꺼짐 · 시뮬레이션 모드'
    });
    setPrefs({
      cam: false
    });
  };
  useEffect(() => {
    if (prefs.cam !== false) startCamera();else setTrack({
      mode: 'sim',
      note: '카메라 꺼짐 · 시뮬레이션 모드'
    });
    window.__lfCam = () => ({
      running: cam.current.running,
      visible: cam.current.faceVisible,
      vt: cam.current.video && cam.current.video.currentTime || 0,
      latest: cam.current.latest && {
        ...cam.current.latest
      },
      blend: cam.current.lastBlend && {
        ...cam.current.lastBlend
      }
    });
    // 카메라 없이 합성 블렌드셰이프를 실제 인식 파이프라인(평활·기준선·뽀뽀 유지)에 넣어 보는 진단용
    // eyes(선택): { L, R } = 본인 왼눈·오른눈의 EAR(뜬 눈 ≈ .30, 감은 눈 ≈ .10) → 눈꺼풀 랜드마크까지 합성해 EAR 경로도 시험
    /* b: 블렌드셰이프 · eyes: { L, R } = 본인 왼눈·오른눈 EAR(뜬 눈 ≈ .30, 감은 눈 ≈ .10)
     * · opts.eyeW: 눈 가로 픽셀(기본 25.6 = 320px 화면의 .08) — 320×240 앞 카메라에서 6~9px 로 찍히는 조건을 재현 */
    window.__lfCamFeed = (b, eyes, opts) => {
      const c = cam.current;
      if (!c || !c._ingest) return null;
      const cats = Object.keys(b || {}).map(k => ({
        categoryName: k,
        score: b[k]
      }));
      const lm = [];
      const pt = (x, y) => ({
        x,
        y,
        z: 0
      });
      lm[33] = pt(.32, .42);
      lm[263] = pt(.68, .42);
      lm[1] = pt(.5, .55);
      lm[234] = pt(.22, .52);
      lm[454] = pt(.78, .52);
      if (eyes) {
        const vw = c.video && c.video.videoWidth || 320,
          vh = c.video && c.video.videoHeight || 240;
        const wPx = opts && opts.eyeW ? +opts.eyeW : vw * .08;
        const w = wPx / vw;
        const put = (idx, cx, ear) => {
          const h = clamp(+ear || 0) * w * vw / (2 * vh),
            y = .42; // EAR = 2h·H / (w·W)
          lm[idx[0]] = pt(cx - w / 2, y);
          lm[idx[3]] = pt(cx + w / 2, y);
          lm[idx[1]] = pt(cx - w / 6, y - h);
          lm[idx[5]] = pt(cx - w / 6, y + h);
          lm[idx[2]] = pt(cx + w / 6, y - h);
          lm[idx[4]] = pt(cx + w / 6, y + h);
        };
        put(EAR_EYES.b, .64, eyes.L);
        put(EAR_EYES.a, .36, eyes.R);
      }
      c._ingest({
        faceLandmarks: [lm],
        faceBlendshapes: [{
          categories: cats
        }]
      }, c.video || null);
      return c.latest ? {
        ...c.latest
      } : null;
    };
    window.__lfEyes = () => cam.current.eyes.dbg ? {
      ...cam.current.eyes.dbg
    } : null;
    window.__lfTongue = () => cam.current.tpxLast ? {
      ...cam.current.tpxLast,
      base: cam.current.tpx && cam.current.tpx.muc
    } : null;
    window.__lfEyesReset = () => {
      cam.current.eyes.reset();
      cam.current.tng = null;
      return true;
    };
    window.__lfExprNow = () => ({
      ...meExpr.current
    });
    window.__lfState = () => ({
      away: awayRef.current,
      st: stRef.current,
      hidden: document.hidden,
      lastFace: cam.current.lastFace || 0,
      t: performance.now()
    });
    window.__lfPeerExpr = () => ({
      ...(partsRef.current[peer] ? partsRef.current[peer].expr : NEUTRAL)
    });
    window.__lfParts = () => {
      const out = {};
      for (const [id, pt] of Object.entries(partsRef.current)) {
        out[id] = {
          status: pt.status,
          seat: pt.seat,
          st: pt.st,
          why: pt.why,
          mic: pt.mic,
          speaking: +pt.speaking.toFixed(2),
          expr: {
            ...pt.expr
          },
          pin: pt.board.pin,
          note: pt.board.note && pt.board.note.text,
          noteAt: pt.board.noteAt
        };
      }
      return out;
    };
    window.__lfWho = () => ({
      me,
      seat: mySeat,
      group: isGroup,
      peer,
      others: othersRef.current.map(o => o.id + '/' + o.key)
    });
    return () => {
      cam.current.stop();
      meter.current.stop();
      releaseWake();
      delete window.__lfCam;
      delete window.__lfEyes;
      delete window.__lfExprNow;
      delete window.__lfState;
      delete window.__lfPeerExpr;
      delete window.__lfParts;
      delete window.__lfWho;
    };
  }, []);
  useEffect(() => {
    const retry = () => {
      if (audioBlocked.current && live.current.spk) {
        audioBlocked.current = false;
        playAudio();
      }
    };
    window.addEventListener('pointerdown', retry, {
      passive: true
    });
    window.addEventListener('keydown', retry);
    return () => {
      window.removeEventListener('pointerdown', retry);
      window.removeEventListener('keydown', retry);
    };
  }, []);

  /* ── 컨트롤 자동 흐림 (스텔스) ── */
  useEffect(() => {
    let t = 0;
    const wakeUp = () => {
      setIdle(false);
      clearTimeout(t);
      t = setTimeout(() => setIdle(true), 6000);
    };
    wakeUp();
    const evs = ['pointerdown', 'pointermove', 'keydown', 'touchstart', 'wheel'];
    evs.forEach(ev => window.addEventListener(ev, wakeUp, {
      passive: true
    }));
    return () => {
      clearTimeout(t);
      evs.forEach(ev => window.removeEventListener(ev, wakeUp));
    };
  }, []);

  /* ── 보내기 ── */
  const heldNote = what => {
    if (!others.length) {
      showWhisper(`${what} 올려 뒀어요 · 들어오는 사람에게 바로 보여요`, 'sys');
      return true;
    }
    return false;
  };
  const sendStamp = i => {
    const s = STAMPS[i];
    if (!s) return;
    if (myBoard.current.pin === s.e) {
      setPin(null);
      return;
    }
    setPin(s.e);
    setFlies(f => [...f.slice(-5), {
      id: rid(),
      i
    }]);
    heldNote('스탬프를');
  };
  const sendText = ev => {
    ev && ev.preventDefault();
    const text = draft.trim().slice(0, 60);
    if (!text) {
      setComposing(false);
      return;
    }
    setNote({
      id: rid(8),
      text
    });
    pushChat(me, text, now(), true);
    setDraft('');
    setComposing(false);
    heldNote('메시지를');
  };
  const takeDownMine = () => setNote(null);
  const dismissNote = id => {
    const pt = partOf(id);
    if (!pt || !pt.board.note) return;
    pt.board.dismissed = pt.board.note.id;
    pt.board.note = null;
    bump();
    tr.current && tr.current.send('note-down', {
      id: pt.board.dismissed
    });
  };

  /* ── 내보내기 · 나가기 ── */
  const kickGuest = id => {
    const target = id || peer;
    if (!target) return;
    tr.current && tr.current.dropPeer(target);
    const pt = partOf(target);
    if (pt) {
      pt.status = 'offline';
      pt.mic = false;
      pt.speaking = 0;
      bump();
    }
    tr.current && tr.current.send('kick', {
      to: target,
      who: target
    }, target);
    Srv.kick(conn.code, me, {
      guestId: target
    });
    setMenu(false);
    showWhisper(`${target} 님을 내보냈어요`, 'sys');
  };
  const leaveRoom = () => {
    leaving.current = true;
    Srv.leave(conn.code, conn.ticket);
    exit('left');
  };
  const deleteAndLeave = async () => {
    leaving.current = true;
    const r = await Srv.deleteRoom(conn.code, me);
    if (r.ok || r.reason === 'missing') {
      exit('deleted');
      return;
    }
    leaving.current = false;
    setExitAsk(false);
    showWhisper('방을 없애지 못했어요 · 연결을 확인하고 다시 눌러 주세요', 'sys');
  };
  const askExit = () => {
    if (conn.kind === 'friend') {
      exit('home');
      return;
    }
    setMenu(false);
    setPanel(false);
    setExitAsk(true);
  };
  useEffect(() => {
    if (composing) {
      const t = setTimeout(() => inputRef.current && inputRef.current.focus(), 30);
      return () => clearTimeout(t);
    }
  }, [composing]);
  const sendChatText = ev => {
    ev && ev.preventDefault();
    const text = chatDraft.trim().slice(0, 60);
    if (!text) return;
    setNote({
      id: rid(8),
      text
    });
    pushChat(me, text, now(), true);
    setChatDraft('');
    heldNote('메시지를');
  };
  /* 새 말이 오면 대화창을 아래로 (열려 있을 때만) */
  useEffect(() => {
    if (!chatOpen) return;
    const toEnd = () => {
      const el = chatEnd.current;
      if (el) el.scrollTop = el.scrollHeight;
    };
    toEnd();
    const t = setTimeout(toEnd, 80);
    return () => clearTimeout(t);
  }, [chatOpen, chatLog.length]);
  useEffect(() => {
    if (!chatOpen) return;
    const onKey = e => {
      if (e.key === 'Escape') closeChat();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [chatOpen]);
  const noteSig = [peer, P && P.board.note && P.board.note.id, myNote && myNote.id, prefs.view, ghost, isGroup].join('|');
  useEffect(() => {
    const el = bubRef.current;
    if (!el) return;
    const toEnd = () => {
      el.scrollTop = el.scrollHeight;
    };
    toEnd();
    if (typeof ResizeObserver !== 'function') return;
    const ro = new ResizeObserver(toEnd);
    ro.observe(el);
    return () => ro.disconnect();
  }, [noteSig]);

  /* ── 음성 ── */
  const toggleMic = async () => {
    if (mic) {
      meter.current.stop();
      tr.current && tr.current.setMic(null);
      setMic(false);
      setMicLevel(0);
      setMicNote('');
      setTimeout(() => tr.current && tr.current.sendPresence(presence(false)), 0);
      return;
    }
    /* 중계(회사망)에서도 마이크는 켜 둡니다. 소리는 P2P가 붙는 순간부터 흐르고
     * (예전엔 중계일 때 아예 켜지지 않아, 폰에서는 마이크 버튼이 먹통처럼 보였습니다) */
    setMic(true);
    playAudio();
    try {
      await meter.current.start();
      tr.current && tr.current.setMic(meter.current.stream);
      const p2p = !!(tr.current && tr.current.connected);
      setMicNote(others.length ? p2p ? '마이크 켜짐 · 이어폰을 끼면 다른 사람 목소리도 들려요' : '마이크 켜짐 · 직접 연결이 붙는 대로 목소리가 전해져요' : '마이크 켜짐 · 상대가 들어오면 목소리가 전해져요');
      if (IOS) showWhisper('마이크 켜짐', 'sys');
      // 마이크를 켜는 건 '통화하겠다'는 뜻이니, 꺼 둔 상대 소리도 함께 켭니다 (귀 아이콘으로 다시 끔)
      if (!live.current.spk) {
        setSpk(true);
        muteAll(false);
        audioBlocked.current = false;
        playAudio();
        setMicNote(n => n + ' · 상대 소리도 함께 켰어요');
      }
    } catch (e) {
      setMic(false);
      setMicLevel(0);
      const why = micReason(e);
      setMicNote(why);
      showWhisper(why, 'sys');
    }
    setTimeout(() => tr.current && tr.current.sendPresence(presence(false)), 0);
  };
  const toggleSpk = () => {
    const next = !spk;
    setSpk(next);
    muteAll(!next);
    if (next) {
      audioBlocked.current = false;
      playAudio();
    }
    setTimeout(() => tr.current && tr.current.sendPresence(presence(false)), 0);
  };

  /* ── 화면 꺼짐 방지 ── */
  async function requestWake() {
    try {
      if (!isFeatureAllowed('screen-wake-lock') || !navigator.wakeLock) throw tagErr('policy');
      const l = await navigator.wakeLock.request('screen');
      wakeLock.current = l;
      setWake(true);
      setWakeNote('화면이 꺼지지 않게 유지 중');
      l.addEventListener('release', () => {
        if (wakeLock.current === l) wakeLock.current = 'want';
      });
    } catch (e) {
      wakeLock.current = null;
      setWake(false);
      setWakeNote('이 화면에서는 화면 꺼짐 방지를 쓸 수 없어요.');
    }
  }
  function releaseWake() {
    const l = wakeLock.current;
    wakeLock.current = null;
    setWake(false);
    setWakeNote('');
    if (l && typeof l === 'object') {
      try {
        l.release().catch(() => {});
      } catch (e) {}
    }
  }

  /* ── 친구 등록 ── */
  const requestFriend = async () => {
    const p = peer;
    if (!p) return;
    Acct.update(me, d => {
      d.contacts[p] = d.contacts[p] || {
        addedAt: now(),
        via: 'room'
      };
    });
    setMenu(false);
    showWhisper(`${p} 님에게 친구 요청을 보내는 중…`, 'sys');
    const r = await Srv.sendRequest(me, p);
    showWhisper(r.status === 'pending' ? `${p} 님에게 친구 요청을 보냈어요` : r.status === 'accepted' || r.status === 'friends' ? `이제 ${p} 님과 친구예요 · 다음부터 비밀번호 없이 바로 이어져요` : '요청을 보내지 못했어요 · 잠시 뒤 다시 시도해 주세요', 'sys');
  };
  const acceptFromPeer = async q => {
    await Srv.respond(q.id, me, true);
    Acct.update(me, d => {
      d.contacts[q.from] = d.contacts[q.from] || {
        addedAt: now(),
        via: 'room'
      };
    });
    setMenu(false);
    onSwitchFriend(q.from);
  };

  /* ── 자리 비움·회사 상태: 바뀌면 바로 알림 ── */
  useEffect(() => {
    awayRef.current = myAway;
    tr.current && tr.current.sendPresence(presence(false));
  }, [myAway]);
  useEffect(() => {
    stRef.current = myStatus;
    try {
      sstore.set('lf.v2.mystat', myStatus);
    } catch (e) {}
    tr.current && tr.current.sendPresence(presence(false));
  }, [myStatus]);

  /* ── 헤더 길게 누르기 → 메뉴 ── */
  const openMenu = () => {
    setConfirmLeave(false);
    setMenu(true);
  };
  const hdrDown = () => {
    clearTimeout(lp.current);
    setPressing(true);
    lp.current = setTimeout(() => {
      setPressing(false);
      openMenu();
    }, 650);
  };
  const hdrUp = () => {
    clearTimeout(lp.current);
    setPressing(false);
  };

  /* ── 키보드 (데스크톱) ── */
  useEffect(() => {
    const onKey = e => {
      const tag = e.target && e.target.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA') {
        if (e.key === 'Escape') {
          setComposing(false);
          setDraft('');
          setMenu(false);
          setPanel(false);
          setExitAsk(false);
          e.target.blur && e.target.blur();
        }
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey || e.repeat) return;
      if (tag === 'BUTTON' && (e.key === 'Enter' || e.key === ' ')) return;
      const k = e.key;
      if (k === 'Escape') {
        setPanel(false);
        setMenu(false);
        setComposing(false);
        setExitAsk(false);
        return;
      }
      if (k === 'd' || k === 'D' || k === '`') {
        setPanel(p => !p);
        return;
      }
      if (live.current.panel || FINE_POINTER) {
        const t = {
          b: 'blink',
          s: 'smile',
          o: 'jaw',
          f: 'frown',
          t: 'tilt',
          m: 'tongue',
          w: 'wink'
        }[k.toLowerCase()];
        if (t) {
          sim.current.trigger(t);
          return;
        }
        if (live.current.panel) return;
      }
      if (live.current.menu || live.current.exitAsk) return;
      if (k >= '1' && k <= '6') {
        sendStamp(+k - 1);
        return;
      }
      if (k === 'Enter') {
        e.preventDefault();
        setComposing(true);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  /* ── 얼굴 소스 ── */
  /* 큰 얼굴은 ref 로 읽습니다 — 표정은 리렌더 없이 자주 오므로, 렌더 시점에 잡아 둔 값이 아니라
   *  '지금' 값을 그려야 내 화면과 상대 화면의 표정이 어긋나지 않습니다. */
  const peerRef = useRef(peer);
  peerRef.current = peer;
  const centerTarget = () => {
    if (live.current.view === 'me') return meExpr.current;
    const pt = partsRef.current[peerRef.current] || null;
    if (!pt || pt.status === 'offline') return SLEEP;
    return pt.status === 'away' ? AWAY_FACE : pt.expr;
  };
  const centerDim = () => {
    if (live.current.view === 'me') return 1;
    const pt = partsRef.current[peerRef.current] || null;
    return !pt || pt.status === 'offline' ? .32 : pt.status === 'away' ? .55 : 1;
  };
  const meTarget = () => awayRef.current ? AWAY_FACE : meExpr.current;
  const myTag = myStatus ? STATUS_MAP[myStatus] : myAway ? AWAY_TAG : null;
  const room = isRoom ? Srv.room(conn.code) : null;
  const ghostGuest = isHost && !!peer && ghost && !isGroup;
  const peerTag = !peer || !P || ghostGuest || P.status === 'offline' ? null : P.st && STATUS_MAP[P.st] ? STATUS_MAP[P.st] : P.status === 'away' ? AWAY_TAG : null;
  const peerView = ghostGuest ? null : peer;
  const peerNoteV = ghostGuest || !P ? null : P.board.note;
  const peerPinV = ghostGuest || !P ? null : P.board.pin;
  const peerHandV = !P || P.status === 'offline' ? null : P.hand;
  const shownHand = prefs.view === 'me' ? myHand : peerHandV;
  const shownPin = prefs.view === 'me' ? myPin : peerPinV;
  const pinDim = prefs.view !== 'me' && P && P.status === 'offline';
  const pipShown = prefs.view !== 'me';
  const centerHasPeer = !!peerNoteV && pipShown;
  const centerBoth = centerHasPeer && !!myNote;
  const noteOrder = (!pipShown ? ['peer', 'mine'] : ['peer']).filter(n => n === 'peer' ? !!peerNoteV : !!myNote);
  const peerIsAccount = !!peer && (conn.kind === 'friend' || conn.role === 'guest' ? true : P && P.acct != null ? P.acct : false);
  const fState = peer && isAccount && peerIsAccount && Srv.friendState(me, peer) !== 'unknown' ? contactState(me, peer) : null;
  const incomingQ = fState === 'incoming' ? Srv.between(me, peer) : null;
  const tileIds = [me, ...others.map(o => o.id)];
  let hint = '';
  if (prefs.view === 'me' && !isGroup) hint = '상대 화면에는 이 표정이 보여요';else if (!others.length) hint = isRoom ? '링크를 받은 사람이 비밀번호를 넣고 들어오면 바로 이어져요' : '이어지는 중…';else if (ghostGuest) hint = `${peer} 님이 응답하지 않아요 · 다시 들어오면 바로 이어져요`;else if (isHost && P && P.status === 'offline' && !isGroup) hint = `${peer} 님과 잇는 중…`;else if (booted && P && P.status === 'offline' && !isGroup) hint = `${peer} 님을 기다리는 중 · 상대가 앱을 열면 바로 이어져요`;else if (P && P.status === 'away' && !isGroup) hint = P.why === 'face' ? `${peer} 님이 잠깐 자리를 비웠어요` : `${peer} 님 화면이 잠시 꺼져 있어요`;
  const statusLabel = !peer ? '손님 없음' : ghostGuest ? '응답 없음' : P && P.status === 'offline' ? '잇는 중' : P && P.st && STATUS_MAP[P.st] ? `${STATUS_MAP[P.st].e} ${STATUS_MAP[P.st].label}` : {
    online: '연결됨',
    away: '자리 비움',
    offline: '오프라인'
  }[P ? P.status : 'offline'];
  const camOn = track.mode === 'camera';
  const friendRow = (() => {
    if (!peer) return '—';
    if (!isAccount) return '계정을 만들면 친구로 등록할 수 있어요';
    if (!peerIsAccount) return '상대가 손님이라 친구 등록 불가';
    return {
      friends: `친구 · ${fmtDate(Srv.friendSince(me, peer))} 수락`,
      outgoing: '요청 보냄 · 수락 대기',
      incoming: '요청 받음 · 수락 대기',
      declined: '요청 거절됨',
      saved: '친구 아님'
    }[fState];
  })();
  const friendActions = isAccount && peerIsAccount && peer && conn.kind === 'room' && (fState === 'incoming' ? /*#__PURE__*/React.createElement("button", {
    className: "btn",
    onClick: () => acceptFromPeer(incomingQ)
  }, peer, " \uB2D8 \uCE5C\uAD6C \uC694\uCCAD \uC218\uB77D") : fState === 'saved' || fState === 'declined' ? /*#__PURE__*/React.createElement("button", {
    className: "btn",
    onClick: requestFriend
  }, peer, " \uB2D8\uC5D0\uAC8C \uCE5C\uAD6C \uC694\uCCAD") : fState === 'outgoing' ? /*#__PURE__*/React.createElement("button", {
    className: "btn",
    disabled: true
  }, "\uCE5C\uAD6C \uC694\uCCAD \uBCF4\uB0C4 \xB7 \uC218\uB77D \uB300\uAE30 \uC911") : /*#__PURE__*/React.createElement("p", {
    className: "note menu-note"
  }, peer, " \uB2D8\uACFC\uB294 \uC774\uBBF8 \uCE5C\uAD6C\uC608\uC694. \uB2E4\uC74C\uBD80\uD130 \uCE5C\uAD6C \uBAA9\uB85D\uC5D0\uC11C \uBC14\uB85C \uC774\uC5B4\uC838\uC694."));
  const guestCount = others.length; // 사람이 보이면 서버 사본보다 이 값이 정확합니다(프레즌스 기준)
  const roomGuestCount = isRoom && room ? roomGuests(room).length : 0;

  /* ── 공통 조각 ── */
  const exitBtn = /*#__PURE__*/React.createElement("button", {
    className: 'exitbtn' + (idle && !composing && !panel && !menu && !chatOpen ? ' idle' : ''),
    onClick: askExit,
    "aria-label": conn.kind === 'friend' ? '친구 목록으로 나가기' : isHost ? '방에서 나가기 (방 없애기)' : '방 나가기'
  }, Icon.exit, /*#__PURE__*/React.createElement("span", null, "\uB098\uAC00\uAE30"));
  const header = /*#__PURE__*/React.createElement("header", {
    className: 'hdr' + (pressing ? ' pressing' : ''),
    onPointerDown: hdrDown,
    onPointerUp: hdrUp,
    onPointerLeave: hdrUp,
    onPointerCancel: hdrUp,
    onContextMenu: e => {
      e.preventDefault();
      openMenu();
    },
    "aria-label": isGroup ? `${tileIds.length}명 접속 · ${conn.code}. 길게 누르면 메뉴` : `${peerView || '손님 없음'} · ${statusLabel}. 길게 누르면 메뉴`
  }, /*#__PURE__*/React.createElement("span", {
    className: 'dot ' + (isGroup ? others.some(o => partsRef.current[o.id] && partsRef.current[o.id].status !== 'offline') ? 'online' : 'offline' : P ? P.status : 'offline')
  }), /*#__PURE__*/React.createElement("span", null, isGroup ? `${tileIds.length}명 · 방 ${conn.code}` : peerView || '손님 기다리는 중'), isGroup ? /*#__PURE__*/React.createElement("span", {
    className: "gcount"
  }, others.length, "/3") : null, !isGroup && P && P.mic && /*#__PURE__*/React.createElement("span", {
    className: "pmic"
  }, Icon.mic(true)), !isGroup && P && P.mic && P.speaking > .14 && /*#__PURE__*/React.createElement("span", {
    className: "bars",
    "aria-hidden": "true"
  }, /*#__PURE__*/React.createElement("i", null), /*#__PURE__*/React.createElement("i", null), /*#__PURE__*/React.createElement("i", null)));
  const dock = /*#__PURE__*/React.createElement("footer", {
    className: 'dock' + (idle && !composing && !panel && !menu && !chatOpen ? ' idle' : '')
  }, /*#__PURE__*/React.createElement("div", {
    className: "statusbar",
    role: "group",
    "aria-label": "\uD68C\uC0AC \uC0C1\uD0DC"
  }, STATUSES.map(s => /*#__PURE__*/React.createElement("button", {
    key: s.k,
    className: 'st' + (myStatus === s.k ? ' on' : ''),
    "aria-pressed": myStatus === s.k,
    "aria-label": myStatus === s.k ? `${s.label} 해제` : `${s.label}(으)로 표시`,
    title: myStatus === s.k ? `${s.label} 해제` : `${s.label}(으)로 표시`,
    onClick: () => setMyStatus(cur => cur === s.k ? '' : s.k)
  }, /*#__PURE__*/React.createElement("span", {
    className: "te"
  }, s.e), s.label))), composing ? /*#__PURE__*/React.createElement("form", {
    className: "composer",
    onSubmit: sendText
  }, /*#__PURE__*/React.createElement("input", {
    id: "lf-msg",
    ref: inputRef,
    value: draft,
    maxLength: 60,
    placeholder: "\uD55C \uC904 \uBA54\uC2DC\uC9C0",
    autoComplete: "off",
    enterKeyHint: "send",
    onChange: e => setDraft(e.target.value),
    onBlur: () => {
      if (!draft.trim()) setComposing(false);
    },
    "aria-label": "\uD55C \uC904 \uBA54\uC2DC\uC9C0"
  }), /*#__PURE__*/React.createElement("button", {
    type: "submit",
    className: "send",
    onMouseDown: e => e.preventDefault()
  }, "\uBCF4\uB0B4\uAE30"), /*#__PURE__*/React.createElement("button", {
    type: "button",
    className: "x",
    "aria-label": "\uB2EB\uAE30",
    onMouseDown: e => e.preventDefault(),
    onClick: () => {
      setDraft('');
      setComposing(false);
    }
  }, "\xD7")) : /*#__PURE__*/React.createElement("div", {
    className: "stamps"
  }, STAMPS.map((s, i) => /*#__PURE__*/React.createElement("button", {
    key: s.e,
    className: 'stamp' + (myPin === s.e ? ' on' : ''),
    "aria-pressed": myPin === s.e,
    "aria-label": myPin === s.e ? `${s.label} 내리기` : `${s.label} 고정`,
    title: `${s.label} (${i + 1}) · ${myPin === s.e ? '다시 누르면 내림' : '누르면 고정'}`,
    onClick: () => sendStamp(i)
  }, s.e, flies.filter(f => f.i === i).map(f => /*#__PURE__*/React.createElement("span", {
    key: f.id,
    className: "fly",
    "aria-hidden": "true",
    onAnimationEnd: () => setFlies(x => x.filter(y => y.id !== f.id))
  }, s.e)))), /*#__PURE__*/React.createElement("button", {
    className: "stamp pen",
    "aria-label": "\uD55C \uC904 \uBA54\uC2DC\uC9C0 \uC4F0\uAE30",
    title: "\uD55C \uC904 \uBA54\uC2DC\uC9C0 (Enter)",
    onClick: () => setComposing(true)
  }, Icon.pen)), /*#__PURE__*/React.createElement("div", {
    className: "tools"
  }, /*#__PURE__*/React.createElement("button", {
    className: 'tool' + (mic ? ' on' : ''),
    "aria-pressed": mic,
    "aria-label": mic ? '마이크 끄기' : '마이크 켜기',
    onClick: toggleMic
  }, Icon.mic(mic), mic && meter.current.live && /*#__PURE__*/React.createElement("span", {
    className: "lvl",
    style: {
      '--l': micLevel
    }
  })), /*#__PURE__*/React.createElement("button", {
    className: 'tool' + (spk ? ' on' : ''),
    "aria-pressed": spk,
    "aria-label": spk ? '상대 소리 끄기' : '상대 소리 켜기',
    onClick: toggleSpk
  }, Icon.ear(spk)), /*#__PURE__*/React.createElement("span", {
    className: "grow"
  }), /*#__PURE__*/React.createElement("button", {
    className: 'tool chatbtn' + (chatOpen ? ' on' : ''),
    "aria-pressed": chatOpen,
    "aria-label": chatOpen ? '대화창 닫기' : '대화 로그 열기',
    title: "대화 로그",
    onClick: () => chatOpen ? closeChat() : openChat()
  }, Icon.chat, chatUnread > 0 && /*#__PURE__*/React.createElement("span", {
    className: "chatdot"
  }, chatUnread > 9 ? "9+" : chatUnread)), 
/*#__PURE__*/React.createElement("button", {
    className: "tool",
    "aria-label": "\uB370\uBAA8 \uD328\uB110 \uC5F4\uAE30",
    title: "\uB370\uBAA8 \uD328\uB110 (D)",
    onClick: () => setPanel(true)
  }, Icon.dots)));

  /* ── 3~4명: 줌 갤러리식 2×2 ── */
  const groupBody = /*#__PURE__*/React.createElement("div", {
    className: 'grid ' + (tileIds.length === 4 ? 'g4' : 'g3'),
    role: "group",
    "aria-label": "\uCC38\uAC00\uC790 \uD45C\uC815"
  }, tileIds.map(id => {
    const isMe = id === me;
    const pt = isMe ? {
      status: myAway ? 'away' : 'online',
      mic,
      speaking: micLevel,
      st: myStatus,
      why: myAway ? 'face' : ''
    } : partOf(id);
    const tag = isMe ? myTag : pt && pt.status !== 'offline' ? pt.st && STATUS_MAP[pt.st] ? STATUS_MAP[pt.st] : pt.status === 'away' ? AWAY_TAG : null : null;
    const pin = isMe ? myPin : pt && pt.status !== 'offline' ? pt.board.pin : null;
    const note = isMe ? myNote : pt && pt.status !== 'offline' ? pt.board.note : null;
    const hand = isMe ? myHand : pt && pt.status !== 'offline' ? pt.hand : null;
    return /*#__PURE__*/React.createElement(GTile, {
      key: id,
      id: id,
      isMe: isMe,
      p: pt,
      tag: tag,
      pin: pin,
      note: note,
      hand: hand,
      canKick: isHost && !isMe,
      onKick: () => kickGuest(id),
      onDismiss: () => isMe ? takeDownMine() : dismissNote(id),
      getTarget: () => isMe ? awayRef.current ? AWAY_FACE : meExpr.current : pt && pt.status !== 'offline' ? pt.status === 'away' ? AWAY_FACE : pt.expr : SLEEP,
      getDim: () => isMe ? 1 : !pt || pt.status === 'offline' ? .32 : pt.status === 'away' ? .55 : 1
    });
  }));

  /* ── 2명: 지금까지의 화면 (상대 큰 얼굴 + 내 구석 PiP) ── */
  const soloBody = /*#__PURE__*/React.createElement(React.Fragment, null, pipShown && /*#__PURE__*/React.createElement("div", {
    className: 'pip' + (myTag && myTag.k === 'away' ? ' away' : ''),
    "aria-hidden": "true"
  }, /*#__PURE__*/React.createElement(Face, {
    className: "pipface",
    getTarget: meTarget,
    startClosed: false,
    cry: myPin === '😢'
  }), myPin && /*#__PURE__*/React.createElement("span", {
    key: myPin,
    className: "pippin"
  }, myPin), myHand && /*#__PURE__*/React.createElement("span", {
    key: 'h' + myHand.t,
    className: "piphand",
    role: "img",
    "aria-label": `나 · ${HANDS[myHand.g].label}`
  }, HANDS[myHand.g].e), myTag && /*#__PURE__*/React.createElement("span", {
    className: 'piptag ' + (myTag.k === 'away' ? 'away' : 'st')
  }, /*#__PURE__*/React.createElement("span", {
    className: "te"
  }, myTag.e), /*#__PURE__*/React.createElement("span", {
    className: "tl"
  }, myTag.label))), pipShown && myNote && /*#__PURE__*/React.createElement("div", {
    className: "mynote"
  }, /*#__PURE__*/React.createElement("div", {
    key: 'm' + myNote.id,
    className: "bub mine"
  }, /*#__PURE__*/React.createElement("div", {
    className: "bt"
  }, /*#__PURE__*/React.createElement("span", {
    className: "who"
  }, "\uB098"), /*#__PURE__*/React.createElement("p", {
    className: "tx"
  }, myNote.text)), /*#__PURE__*/React.createElement("button", {
    className: "down",
    onClick: takeDownMine,
    "aria-label": "\uB0B4 \uBA54\uC2DC\uC9C0 \uB0B4\uB9AC\uAE30"
  }, "\uB0B4\uB9AC\uAE30"))), /*#__PURE__*/React.createElement("div", {
    className: 'center' + (noteOrder.length ? ' talk' : '') + (centerHasPeer ? ' peer-talk' : '') + (centerBoth ? ' both' : '')
  }, noteOrder.length > 0 && /*#__PURE__*/React.createElement("div", {
    className: "bubbles",
    ref: bubRef,
    "aria-live": "polite"
  }, noteOrder.map(n => n === 'peer' ? /*#__PURE__*/React.createElement("div", {
    key: 'p' + peerNoteV.id,
    className: "bub peer"
  }, /*#__PURE__*/React.createElement("div", {
    className: "bt"
  }, /*#__PURE__*/React.createElement("span", {
    className: "who"
  }, peer || '상대'), /*#__PURE__*/React.createElement("p", {
    className: "tx"
  }, peerNoteV.text)), /*#__PURE__*/React.createElement("button", {
    className: "down",
    onClick: () => dismissNote(peer),
    "aria-label": `${peer || '상대'} 님 메시지 내리기`
  }, "\uB0B4\uB9AC\uAE30")) : /*#__PURE__*/React.createElement("div", {
    key: 'm' + myNote.id,
    className: "bub mine"
  }, /*#__PURE__*/React.createElement("div", {
    className: "bt"
  }, /*#__PURE__*/React.createElement("span", {
    className: "who"
  }, "\uB098"), /*#__PURE__*/React.createElement("p", {
    className: "tx"
  }, myNote.text)), /*#__PURE__*/React.createElement("button", {
    className: "down",
    onClick: takeDownMine,
    "aria-label": "\uB0B4 \uBA54\uC2DC\uC9C0 \uB0B4\uB9AC\uAE30"
  }, "\uB0B4\uB9AC\uAE30")))), /*#__PURE__*/React.createElement("main", {
    className: "stage"
  }, /*#__PURE__*/React.createElement("div", {
    className: "face-wrap"
  }, /*#__PURE__*/React.createElement(Face, {
    className: "face",
    getTarget: centerTarget,
    getDim: centerDim,
    cry: shownPin === '😢',
    smooth: prefs.view === 'me' ? 1 : REMOTE_SMOOTH
  }), shownPin && /*#__PURE__*/React.createElement("div", {
    key: shownPin + (prefs.view === 'me' ? '-me' : '-peer'),
    className: 'pin' + (pinDim ? ' dim' : ''),
    role: "img",
    "aria-label": prefs.view === 'me' ? `내가 고정한 ${shownPin}` : `${peer} 님이 고정한 ${shownPin}`
  }, shownPin), shownHand && /*#__PURE__*/React.createElement("div", {
    key: 'h' + shownHand.t + (prefs.view === 'me' ? '-me' : '-peer'),
    className: 'wand' + (pinDim ? ' dim' : ''),
    role: "img",
    "aria-label": prefs.view === 'me' ? `나 · ${HANDS[shownHand.g].label}` : `${peer} 님 · ${HANDS[shownHand.g].label}`
  }, HANDS[shownHand.g].e), prefs.view === 'partner' && P && P.status === 'offline' && booted && /*#__PURE__*/React.createElement("div", {
    className: "zzz",
    "aria-hidden": "true"
  }, /*#__PURE__*/React.createElement("span", null, "z"), /*#__PURE__*/React.createElement("span", null, "z")), prefs.view === 'partner' && peerTag && /*#__PURE__*/React.createElement("div", {
    className: 'facetag ' + (peerTag.k === 'away' ? 'away' : 'st'),
    role: "img",
    "aria-label": `${peer} · ${peerTag.label}`
  }, /*#__PURE__*/React.createElement("span", {
    className: "te"
  }, peerTag.e), /*#__PURE__*/React.createElement("span", {
    className: "tl"
  }, peerTag.label))), prefs.view === 'me' && /*#__PURE__*/React.createElement("div", {
    className: "viewtag"
  }, "\uB0B4 \uD45C\uC815 \uBBF8\uB9AC\uBCF4\uAE30"))));
  return /*#__PURE__*/React.createElement("div", {
    className: 'app call' + (isGroup ? ' group' : '') + (chatOpen ? ' chat-on' : '')
  }, exitBtn, header, isGroup ? groupBody : soloBody, /*#__PURE__*/React.createElement("div", {
    className: "whisper",
    "aria-live": "polite"
  }, whisper ? /*#__PURE__*/React.createElement("span", {
    key: whisper.id,
    className: 'w ' + whisper.kind,
    style: {
      '--d': whisper.dur + 'ms'
    },
    onAnimationEnd: () => setWhisper(w => w && w.id === whisper.id ? null : w)
  }, whisper.text) : hint && !(peerNoteV || myNote) && !isGroup ? /*#__PURE__*/React.createElement("span", {
    key: hint,
    className: "w hint"
  }, hint) : isGroup && booted && !others.some(o => {
    const q = partsRef.current[o.id];
    return q && q.status !== 'offline';
  }) ? /*#__PURE__*/React.createElement("span", {
    className: "w hint"
  }, "\uB9C1\uD06C\uB97C \uBC1B\uC740 \uC0AC\uB78C\uC774 \uB4E4\uC5B4\uC624\uBA74 \uC5EC\uAE30\uC5D0 \uD568\uAED8 \uBCF4\uC5EC\uC694") : null, ghostGuest && /*#__PURE__*/React.createElement("button", {
    className: "link ghostkick",
    onClick: () => kickGuest(peer)
  }, peer, " \uB2D8 \uC790\uB9AC \uBE44\uC6B0\uAE30")), dock, /*#__PURE__*/React.createElement("audio", {
    ref: audio,
    className: "hidden-audio",
    autoPlay: true,
    playsInline: true,
    "aria-hidden": "true"
  }), /*#__PURE__*/React.createElement("div", {
    ref: audioBox,
    className: "audio-sink",
    "aria-hidden": "true"
  }),   chatOpen && /*#__PURE__*/React.createElement(React.Fragment, null, /*#__PURE__*/React.createElement("div", {
    className: "chatscrim",
    onClick: closeChat,
    "aria-hidden": "true"
  }), /*#__PURE__*/React.createElement("section", {
    className: "chatpanel",
    role: "dialog",
    "aria-label": "대화 로그",
    ref: chatPanelEl
  }, /*#__PURE__*/React.createElement("div", {
    className: "chat-rz chat-rz-l",
    role: "separator",
    "aria-orientation": "vertical",
    "aria-label": "대화창 너비 조절",
    title: "끌어서 너비 조절 (두 번 누르면 기본값)",
    tabIndex: 0,
    onPointerDown: chatRzDown('w'),
    onPointerMove: chatRzMove,
    onPointerUp: chatRzUp,
    onPointerCancel: chatRzUp,
    onKeyDown: chatRzKey('w'),
    onDoubleClick: chatRzReset('w')
  }), /*#__PURE__*/React.createElement("div", {
    className: "chat-rz chat-rz-b",
    role: "separator",
    "aria-orientation": "horizontal",
    "aria-label": "대화창 길이 조절",
    title: "끌어서 길이 조절 (두 번 누르면 기본값)",
    tabIndex: 0,
    onPointerDown: chatRzDown('h'),
    onPointerMove: chatRzMove,
    onPointerUp: chatRzUp,
    onPointerCancel: chatRzUp,
    onKeyDown: chatRzKey('h'),
    onDoubleClick: chatRzReset('h')
  }), /*#__PURE__*/React.createElement("div", {
    className: "chat-rz chat-rz-c",
    role: "separator",
    "aria-label": "대화창 크기 조절 (모서리)",
    title: "끌어서 너비·길이 함께 조절 (두 번 누르면 기본값)",
    tabIndex: -1,
    onPointerDown: chatRzDown('c'),
    onPointerMove: chatRzMove,
    onPointerUp: chatRzUp,
    onPointerCancel: chatRzUp,
    onDoubleClick: chatRzReset('c')
  }), /*#__PURE__*/React.createElement("div", {
    className: "grab chat-grab"
  }), /*#__PURE__*/React.createElement("div", {
    className: "chat-head"
  }, /*#__PURE__*/React.createElement("b", null, "대화"), /*#__PURE__*/React.createElement("span", {
    className: "chat-count"
  }, chatLog.length ? `${chatLog.length}개` : "아직 없음"), /*#__PURE__*/React.createElement("button", {
    className: "chat-x",
    "aria-label": "대화창 닫기",
    onClick: closeChat
  }, "×")), /*#__PURE__*/React.createElement("div", {
    className: "chat-list",
    ref: chatEnd,
    "aria-live": "polite"
  }, chatLog.length === 0 ? /*#__PURE__*/React.createElement("p", {
    className: "chat-empty"
  }, "주고받은 말이 여기에 쌓여요.", /*#__PURE__*/React.createElement("br", null), "얼굴 위에는 각자의 마지막 말만 떠 있어요.") : chatLog.map(m => /*#__PURE__*/React.createElement("div", {
    key: m.id,
    className: "chat-row" + (m.mine ? " mine" : "")
  }, /*#__PURE__*/React.createElement("span", {
    className: "chat-who"
  }, m.mine ? "나" : m.from || (isGroup ? "참가자" : peer || "상대")), /*#__PURE__*/React.createElement("div", {
    className: "chat-bubble"
  }, m.text), /*#__PURE__*/React.createElement("span", {
    className: "chat-time"
  }, fmtClock(m.at))))), /*#__PURE__*/React.createElement("form", {
    className: "chat-form",
    onSubmit: sendChatText
  }, /*#__PURE__*/React.createElement("input", {
    ref: chatInput,
    value: chatDraft,
    maxLength: 60,
    placeholder: "메시지 보내기",
    autoComplete: "off",
    enterKeyHint: "send",
    onChange: e => setChatDraft(e.target.value),
    onFocus: e => {
      const el = e.target;
      setTimeout(() => {
        try {
          el.scrollIntoView({ block: 'center' });
        } catch (x) {}
      }, 260);
    },
    "aria-label": "메시지"
  }), /*#__PURE__*/React.createElement("button", {
    className: "chat-send",
    type: "submit",
    disabled: !chatDraft.trim()
  }, "보내기")))), 
panel && /*#__PURE__*/React.createElement(React.Fragment, null, /*#__PURE__*/React.createElement("div", {
    className: "scrim",
    onClick: () => setPanel(false)
  }), /*#__PURE__*/React.createElement("section", {
    className: "sheet",
    role: "dialog",
    "aria-label": "\uB370\uBAA8 \uD328\uB110"
  }, /*#__PURE__*/React.createElement("div", {
    className: "grab"
  }), /*#__PURE__*/React.createElement("div", {
    className: "sec"
  }, /*#__PURE__*/React.createElement("h3", null, "\uC5F0\uACB0 \uC815\uBCF4"), /*#__PURE__*/React.createElement("div", {
    className: "kv"
  }, /*#__PURE__*/React.createElement("span", null, "\uBC29\uC2DD"), /*#__PURE__*/React.createElement("b", null, conn.kind === 'friend' ? '친구 바로 연결 · 비밀번호 없음' : `초대 방 · 코드 ${conn.code}`), /*#__PURE__*/React.createElement("span", null, "\uB098"), /*#__PURE__*/React.createElement("b", null, me, " ", isAccount ? '(계정)' : '(손님)', isHost ? ' · 방장' : '', isRoom ? ` · 자리 ${mySeat === 'host' ? '방장' : mySeat}` : ''), /*#__PURE__*/React.createElement("span", null, "\uC0C1\uB300"), /*#__PURE__*/React.createElement("b", null, isGroup ? `${tileIds.length}명 함께` : `${peer || '없음'} · ${statusLabel}`), conn.kind === 'room' && /*#__PURE__*/React.createElement(React.Fragment, null, /*#__PURE__*/React.createElement("span", null, "\uBE44\uBC00\uBC88\uD638"), /*#__PURE__*/React.createElement("b", {
    className: "mono"
  }, isHost ? (Acct.get(me).room || {}).password || '—' : '확인 통과')), conn.kind === 'room' && /*#__PURE__*/React.createElement(React.Fragment, null, /*#__PURE__*/React.createElement("span", null, "\uD78C\uD2B8"), /*#__PURE__*/React.createElement("b", null, room && room.hint || '없음')), conn.kind === 'room' && /*#__PURE__*/React.createElement(React.Fragment, null, /*#__PURE__*/React.createElement("span", null, "\uC790\uB9AC"), /*#__PURE__*/React.createElement("b", null, guestCount + 1, "/", 4, " \xB7 ", guestCount < 3 ? '손님 자리 남음' : '가득 참', roomGuestCount !== guestCount ? ` (서버 기록 ${roomGuestCount}/3)` : '')), /*#__PURE__*/React.createElement("span", null, "\uCE5C\uAD6C \uC2B9\uC778"), /*#__PURE__*/React.createElement("b", null, isGroup ? '1:1일 때 등록할 수 있어요' : friendRow), /*#__PURE__*/React.createElement("span", null, "\uCC44\uB110"), /*#__PURE__*/React.createElement("b", {
    className: "mono"
  }, channel), /*#__PURE__*/React.createElement("span", null, "\uC804\uC1A1"), /*#__PURE__*/React.createElement("b", null, link.transport === 'connected' ? '직접 연결 · 음성 가능' : link.transport === 'relay' ? '서버 중계 · 표정·이모지·메시지 (목소리는 직접 연결 시)' : link.transport === 'lost' ? '다시 잇는 중' : link.transport === 'error' ? '연결 서버에 닿지 않아요' : link.transport === 'ready' ? '상대를 기다리는 중' : '시작하는 중')), /*#__PURE__*/React.createElement("div", {
    className: "row"
  }, /*#__PURE__*/React.createElement("button", {
    className: "btn",
    onClick: () => setShowSim(s => !s)
  }, "\uB3D9\uAE30\uD654 \uC0C1\uD0DC ", showSim ? '숨기기' : '보기'), isHost && room && /*#__PURE__*/React.createElement(ShareButton, {
    code: conn.code,
    password: (Acct.get(me).room || {}).password || ''
  })), showSim && /*#__PURE__*/React.createElement(LinkState, null)), /*#__PURE__*/React.createElement("div", {
    className: "sec"
  }, /*#__PURE__*/React.createElement("h3", null, "\uD45C\uC815 \uD2B8\uB798\uD0B9"), /*#__PURE__*/React.createElement("p", {
    className: "note"
  }, track.note, camOn && !camFace ? ' · 얼굴이 안 보여요' : ''), /*#__PURE__*/React.createElement("div", {
    className: "row"
  }, camOn || track.mode === 'loading' ? /*#__PURE__*/React.createElement("button", {
    className: "btn",
    onClick: stopCamera
  }, "\uCE74\uBA54\uB77C \uC911\uC9C0") : /*#__PURE__*/React.createElement("button", {
    className: "btn",
    onClick: startCamera
  }, "\uCE74\uBA54\uB77C \uC2DC\uC791"), /*#__PURE__*/React.createElement("button", {
    className: 'btn' + (prefs.autoSim ? ' on' : ''),
    "aria-pressed": prefs.autoSim,
    onClick: () => setPrefs({
      autoSim: !prefs.autoSim
    }),
    disabled: camOn
  }, "\uC2DC\uBBAC\uB808\uC774\uC158 \uC790\uB3D9 \uC7AC\uC0DD ", prefs.autoSim ? '켬' : '끔'), /*#__PURE__*/React.createElement("button", {
    className: 'btn' + (handsOn ? ' on' : ''),
    "aria-pressed": handsOn,
    onClick: () => setPrefs({
      hands: !handsOn
    })
  }, "\uC190\uB3D9\uC791 \uC778\uC2DD ", handsOn ? '켬' : '끔')), handsOn && /*#__PURE__*/React.createElement("p", {
    className: "note"
  }, "\uCE74\uBA54\uB77C\uB97C \uCF1C\uBA74 \uC190 \uBAA8\uC591\uB3C4 \uD568\uAED8 \uC54C\uC544\uBD10\uC694 \xB7 \uC190 \uC778\uC2DD\uC740 \uD654\uBA74\uACFC \uB530\uB85C(\uBC31\uADF8\uB77C\uC6B4\uB4DC \uC2A4\uB808\uB4DC) \uB3CC\uC544 \uD654\uBA74\uC744 \uBA48\uCD94\uC9C0 \uC54A\uC544\uC694")), /*#__PURE__*/React.createElement("div", {
    className: "sec"
  }, /*#__PURE__*/React.createElement("h3", null, "\uD45C\uC815 \uD14C\uC2A4\uD2B8 \xB7 \uBAA8\uB450\uC758 \uD654\uBA74\uC73C\uB85C \uC804\uC1A1\uB3FC\uC694"), /*#__PURE__*/React.createElement("div", {
    className: "preview"
  }, /*#__PURE__*/React.createElement("div", {
    className: "mini",
    "aria-label": "\uB0B4 \uD45C\uC815"
  }, /*#__PURE__*/React.createElement(Face, {
    getTarget: meTarget,
    startClosed: false
  })), /*#__PURE__*/React.createElement("p", {
    className: "note"
  }, "\uC67C\uCABD\uC740 \uC9C0\uAE08 \uB0B4 \uD45C\uC815\uC774\uC5D0\uC694. \uBC84\uD2BC\uC744 \uB204\uB974\uBA74 \uB0B4 \uC5BC\uAD74\uC774 \uADF8 \uD45C\uC815\uC744 \uC9D3\uACE0, \uD568\uAED8 \uC788\uB294 \uC0AC\uB78C \uD654\uBA74\uC5D0\uB3C4 \uAC19\uC740 \uD45C\uC815\uC774 \uBCF4\uC5EC\uC694.")), /*#__PURE__*/React.createElement("div", {
    className: "tests"
  }, TESTS.map(t => /*#__PURE__*/React.createElement("button", {
    key: t.k,
    className: "btn",
    onClick: () => sim.current.trigger(t.k)
  }, t.label, /*#__PURE__*/React.createElement("kbd", null, t.key)))), /*#__PURE__*/React.createElement("p", {
    className: "note"
  }, "\uCE74\uBA54\uB77C \uC55E\uC5D0\uC11C \uC190 \uBAA8\uC591\uC744 \uC9C0\uC73C\uBA74(\uB530\uBD09 \uD83D\uDC4D \xB7 \uBE0C\uC774 \u270C\uFE0F \xB7 \uC190\uBC14\uB2E5 \uD754\uB4E4\uAE30 \uD83D\uDC4B \xB7 \uC190\uD558\uD2B8 \uD83E\uDEF0) \uBAA8\uB450\uC758 \uD654\uBA74\uC5D0 \uBC14\uB85C \uB5A0\uC694. \uC190\uBC14\uB2E5\uC740 \uC88C\uC6B0\uB85C \uD754\uB4E4\uC5B4 \uC8FC\uC138\uC694. \uC544\uB798 \uBC84\uD2BC\uC73C\uB85C\uB3C4 \uBCF4\uB0BC \uC218 \uC788\uC5B4\uC694."), /*#__PURE__*/React.createElement("div", {
    className: "tests"
  }, HAND_LIST.map(k => /*#__PURE__*/React.createElement("button", {
    key: k,
    className: 'btn' + (myHand && myHand.g === k ? ' on' : ''),
    onClick: () => sendHand(k)
  }, /*#__PURE__*/React.createElement("span", {
    className: "hbtn"
  }, HANDS[k].e), HANDS[k].label)))), /*#__PURE__*/React.createElement("div", {
    className: "sec"
  }, /*#__PURE__*/React.createElement("h3", null, "\uAC00\uC6B4\uB370 \uD654\uBA74"), /*#__PURE__*/React.createElement("div", {
    className: "seg",
    role: "tablist",
    "aria-label": "\uAC00\uC6B4\uB370 \uD654\uBA74"
  }, /*#__PURE__*/React.createElement("button", {
    role: "tab",
    "aria-selected": prefs.view === 'partner',
    className: prefs.view === 'partner' ? 'on' : '',
    onClick: () => setPrefs({
      view: 'partner'
    }),
    disabled: isGroup
  }, "\uC0C1\uB300 \uD45C\uC815"), /*#__PURE__*/React.createElement("button", {
    role: "tab",
    "aria-selected": prefs.view === 'me',
    className: prefs.view === 'me' ? 'on' : '',
    onClick: () => setPrefs({
      view: 'me'
    }),
    disabled: isGroup
  }, "\uB0B4 \uD45C\uC815")), isGroup && /*#__PURE__*/React.createElement("p", {
    className: "note"
  }, "\uC138 \uBA85 \uC774\uC0C1\uC774\uBA74 \uC0AC\uB78C\uB9C8\uB2E4 \uCE78(2\xD72)\uC73C\uB85C \uBCF4\uC5EC\uC694.")), /*#__PURE__*/React.createElement("div", {
    className: "sec"
  }, /*#__PURE__*/React.createElement("h3", null, "\uC74C\uC131 (\uC774\uC5B4\uD3F0 \uAD8C\uC7A5 \xB7 \uB9C8\uC774\uD06C\uB97C \uCF1C\uBA74 \uC0C1\uB300 \uC18C\uB9AC\uB3C4 \uD568\uAED8 \uCF1C\uC838\uC694)"), /*#__PURE__*/React.createElement("div", {
    className: "row"
  }, /*#__PURE__*/React.createElement("button", {
    className: 'btn' + (mic ? ' on' : ''),
    "aria-pressed": mic,
    onClick: toggleMic
  }, Icon.mic(mic), " \uB9C8\uC774\uD06C ", mic ? '켬' : '끔'), /*#__PURE__*/React.createElement("button", {
    className: 'btn' + (spk ? ' on' : ''),
    "aria-pressed": spk,
    onClick: toggleSpk
  }, Icon.ear(spk), " \uC0C1\uB300 \uC18C\uB9AC ", spk ? '켬' : '끔')), micNote && /*#__PURE__*/React.createElement("p", {
    className: "note"
  }, micNote)), /*#__PURE__*/React.createElement("div", {
    className: "sec"
  }, /*#__PURE__*/React.createElement("h3", null, "\uAE30\uD0C0"), /*#__PURE__*/React.createElement("div", {
    className: "row"
  }, /*#__PURE__*/React.createElement("button", {
    className: 'btn' + (wake ? ' on' : ''),
    "aria-pressed": wake,
    onClick: () => wake ? releaseWake() : requestWake()
  }, "\uD654\uBA74 \uAEBC\uC9D0 \uBC29\uC9C0 ", wake ? '켬' : '끔'), /*#__PURE__*/React.createElement("button", {
    className: "btn",
    onClick: () => {
      setPanel(false);
      openMenu();
    }
  }, "\uC5F0\uACB0 \uBA54\uB274")), wakeNote && /*#__PURE__*/React.createElement("p", {
    className: "note"
  }, wakeNote), /*#__PURE__*/React.createElement("p", {
    className: "note"
  }, "\uB2E8\uCD95\uD0A4: 1\u20136 \uC2A4\uD0EC\uD504 \xB7 Enter \uBA54\uC2DC\uC9C0 \xB7 D \uD328\uB110 \xB7 \uD328\uB110\uC5D0\uC11C B S O F T M W \uD45C\uC815 \uD14C\uC2A4\uD2B8 \xB7 Esc \uB2EB\uAE30 \xB7 \uD5E4\uB354 \uAE38\uAC8C \uB204\uB974\uAE30(\uC6B0\uD074\uB9AD) \uC5F0\uACB0 \uBA54\uB274")), /*#__PURE__*/React.createElement("div", {
    className: "row"
  }, /*#__PURE__*/React.createElement("button", {
    className: "btn wide",
    onClick: () => setPanel(false)
  }, "\uB2EB\uAE30")))), menu && /*#__PURE__*/React.createElement(React.Fragment, null, /*#__PURE__*/React.createElement("div", {
    className: "scrim",
    onClick: () => setMenu(false)
  }), /*#__PURE__*/React.createElement("section", {
    className: "sheet",
    role: "dialog",
    "aria-label": "\uC5F0\uACB0 \uBA54\uB274"
  }, /*#__PURE__*/React.createElement("div", {
    className: "grab"
  }), /*#__PURE__*/React.createElement("div", {
    className: "menu-title"
  }, conn.kind === 'friend' ? /*#__PURE__*/React.createElement(React.Fragment, null, "\uCE5C\uAD6C ", /*#__PURE__*/React.createElement("b", null, peer), Srv.friendSince(me, peer) ? ` · ${fmtDate(Srv.friendSince(me, peer))}부터` : '') : isHost ? /*#__PURE__*/React.createElement(React.Fragment, null, "\uB0B4 \uBC29 ", /*#__PURE__*/React.createElement("b", {
    className: "mono"
  }, conn.code), guestCount ? ` · ${guestCount}명 참여 중` : ' · 손님 없음') : /*#__PURE__*/React.createElement(React.Fragment, null, /*#__PURE__*/React.createElement("b", null, peer), " \uB2D8\uC758 \uBC29")), /*#__PURE__*/React.createElement("div", {
    className: "menu"
  }, isHost && room && /*#__PURE__*/React.createElement("div", {
    className: "row"
  }, /*#__PURE__*/React.createElement(ShareButton, {
    code: conn.code,
    password: (Acct.get(me).room || {}).password || '',
    cta: true
  })), isHost && guestCount > 0 && /*#__PURE__*/React.createElement("div", {
    className: "people"
  }, others.map(o => /*#__PURE__*/React.createElement("div", {
    key: o.id,
    className: "prow"
  }, /*#__PURE__*/React.createElement("span", {
    className: 'dot ' + (partsRef.current[o.id] && partsRef.current[o.id].status !== 'offline' ? 'online' : 'offline')
  }), /*#__PURE__*/React.createElement("span", {
    className: "pnm"
  }, o.id), /*#__PURE__*/React.createElement("button", {
    className: "pill ghost danger",
    onClick: () => kickGuest(o.id)
  }, "\uB0B4\uBCF4\uB0B4\uAE30")))), friendActions, conn.kind === 'room' && !isHost && !isAccount && /*#__PURE__*/React.createElement("button", {
    className: "btn",
    onClick: () => exit('become-account')
  }, "\uACC4\uC815 \uB9CC\uB4E4\uACE0 ", peer, " \uB2D8 \uCE5C\uAD6C\uB85C \uB4F1\uB85D"), isAccount && /*#__PURE__*/React.createElement("button", {
    className: "btn",
    onClick: () => exit('home')
  }, "\uCE5C\uAD6C \uBAA9\uB85D\uC73C\uB85C"), isAccount && conn.kind === 'friend' && /*#__PURE__*/React.createElement("button", {
    className: "btn",
    onClick: () => onSettings()
  }, "\uC124\uC815"), conn.kind === 'room' && !isHost && (confirmLeave ? /*#__PURE__*/React.createElement("button", {
    className: "btn danger",
    onClick: leaveRoom
  }, "\uC815\uB9D0 \uB098\uAC08\uAC8C\uC694 (\uB2E4\uC2DC \uB4E4\uC5B4\uC624\uB824\uBA74 \uBE44\uBC00\uBC88\uD638 \uD544\uC694)") : /*#__PURE__*/React.createElement("button", {
    className: "btn danger",
    onClick: () => setConfirmLeave(true)
  }, "\uBC29 \uB098\uAC00\uAE30")), /*#__PURE__*/React.createElement("button", {
    className: "btn",
    onClick: () => setMenu(false)
  }, "\uB2EB\uAE30")))), exitAsk && /*#__PURE__*/React.createElement(React.Fragment, null, /*#__PURE__*/React.createElement("div", {
    className: "scrim",
    onClick: () => setExitAsk(false)
  }), /*#__PURE__*/React.createElement("section", {
    className: "sheet",
    role: "dialog",
    "aria-label": "\uB098\uAC00\uAE30"
  }, /*#__PURE__*/React.createElement("div", {
    className: "grab"
  }), /*#__PURE__*/React.createElement("div", {
    className: "menu-title"
  }, isHost ? /*#__PURE__*/React.createElement(React.Fragment, null, "\uB0B4 \uBC29 ", /*#__PURE__*/React.createElement("b", {
    className: "mono"
  }, conn.code), "\uC5D0\uC11C \uB098\uAC08\uAE4C\uC694?") : /*#__PURE__*/React.createElement(React.Fragment, null, /*#__PURE__*/React.createElement("b", null, peer || '이 방'), " \uB2D8\uC758 \uBC29\uC5D0\uC11C \uB098\uAC08\uAE4C\uC694?")), /*#__PURE__*/React.createElement("div", {
    className: "menu"
  }, isHost && /*#__PURE__*/React.createElement("button", {
    className: "btn danger",
    onClick: deleteAndLeave
  }, "\uBC29 \uC5C6\uC560\uACE0 \uB098\uAC00\uAE30"), isHost && /*#__PURE__*/React.createElement("button", {
    className: "btn",
    onClick: () => exit('home')
  }, "\uBC29\uC740 \uB450\uACE0 \uB098\uAC00\uAE30 (\uC190\uB2D8\uC774 \uC5C6\uC73C\uBA74 10\uBD84 \uB4A4 \uB2EB\uD600\uC694)"), !isHost && /*#__PURE__*/React.createElement("button", {
    className: "btn danger",
    onClick: leaveRoom
  }, "\uBC29 \uB098\uAC00\uAE30 (\uB2E4\uC2DC \uB4E4\uC5B4\uC624\uB824\uBA74 \uBE44\uBC00\uBC88\uD638 \uD544\uC694)"), /*#__PURE__*/React.createElement("button", {
    className: "btn",
    onClick: () => setExitAsk(false)
  }, "\uCDE8\uC18C")))));
}

/* ════════════════════════════════════════════════════════════════
 * 11. 시작 / 계정 고르기 화면
 * ════════════════════════════════════════════════════════════════ */
function Gate({
  reason,
  blocked,
  onCreate,
  onJoin,
  onUse
}) {
  useSrvTick();
  const accts = Mine.list().map(id => Srv.account(id) || {
    id,
    createdAt: 0
  });
  const picking = reason === 'inuse' || reason === 'switch';
  return /*#__PURE__*/React.createElement("div", {
    className: "app"
  }, /*#__PURE__*/React.createElement("div", {
    className: "ob"
  }, /*#__PURE__*/React.createElement(MarkFace, null), /*#__PURE__*/React.createElement("h1", null, picking ? '이 탭에서 쓸 아이디를 골라 주세요' : '선 몇 개로 이어지는 우리 표정'), /*#__PURE__*/React.createElement("p", null, reason === 'inuse' && blocked ? `${blocked.kind === 'acct' ? blocked.id + ' 계정' : '그 손님 이름'}은 다른 탭에서 열려 있어요. 같은 브라우저에서 두 사람을 시험하려면 다른 계정을 쓰거나 새로 만들어요.` : '아이디를 만들면 친구를 저장해 두고 비밀번호 없이 바로 이어질 수 있어요. 휴대폰이든 노트북이든 같은 아이디로 들어오면 그대로 이어져요. 초대 링크를 받았다면 방에 바로 들어가요.'), /*#__PURE__*/React.createElement("button", {
    className: "cta",
    onClick: onCreate
  }, "\uB0B4 \uC544\uC774\uB514 \uB9CC\uB4E4\uAE30"), /*#__PURE__*/React.createElement("button", {
    className: "btn",
    onClick: onJoin
  }, "\uCD08\uB300\uBC1B\uC740 \uBC29\uC5D0 \uB4E4\uC5B4\uAC00\uAE30"), !accts.length && /*#__PURE__*/React.createElement("p", {
    className: "note gate-note"
  }, "\uC774\uBBF8 \uC4F0\uB358 \uC544\uC774\uB514\uAC00 \uC788\uC73C\uBA74 \uC704\uC5D0\uC11C \uAC19\uC740 \uC544\uC774\uB514\uB97C \uB123\uC5B4 \uADF8\uB300\uB85C \uC774\uC5B4\uC11C \uC4F8 \uC218 \uC788\uC5B4\uC694."), accts.length > 0 && /*#__PURE__*/React.createElement("div", {
    className: "list-sec"
  }, /*#__PURE__*/React.createElement("h2", null, "\uC774 \uBE0C\uB77C\uC6B0\uC800\uC758 \uACC4\uC815"), accts.map(a => {
    const busy = Hub.inUse('acct:' + a.id);
    return /*#__PURE__*/React.createElement("div", {
      key: a.id,
      className: "rowc"
    }, /*#__PURE__*/React.createElement("span", {
      className: 'dot ' + (busy ? 'online' : 'offline')
    }), /*#__PURE__*/React.createElement("div", {
      className: "nm"
    }, /*#__PURE__*/React.createElement("b", null, a.id), /*#__PURE__*/React.createElement("span", null, busy ? '다른 탭에서 사용 중' : '이 탭에서 열 수 있어요')), busy ? /*#__PURE__*/React.createElement("button", {
      className: "pill ghost",
      onClick: () => onUse(a.id)
    }, "\uADF8\uB798\uB3C4 \uC5F4\uAE30") : /*#__PURE__*/React.createElement("button", {
      className: "pill",
      onClick: () => onUse(a.id)
    }, "\uC774 \uACC4\uC815\uC73C\uB85C"));
  }))));
}
function Signup({
  initialId = '',
  fromGuest,
  onDone,
  onCancel
}) {
  const [id, setId] = useState(initialId);
  const [pending, setPending] = useState(false);
  const [postErr, setPostErr] = useState('');
  const [takenNow, setTakenNow] = useState(false);
  useSrvTick(false);
  useEffect(() => {
    Srv.peekAccounts();
  }, []);
  const v = id.trim();
  const st = !v ? '' : !ID_RE.test(v) ? 'bad' : Srv.exists(v) ? 'taken' : 'ok';
  const msg = {
    bad: '2–16자, 한글·영문·숫자·_ - . 만 쓸 수 있어요',
    taken: '이미 있는 아이디예요 · 이 기기에서 이어서 쓰려면 아래 버튼을 눌러 주세요',
    ok: '쓸 수 있는 아이디예요',
    '': ''
  }[st];
  const submit = async () => {
    if (st !== 'ok' || pending) return;
    setPending(true);
    setPostErr('');
    const r = await Srv.register(v);
    setPending(false);
    if (r.ok) return onDone(v);
    if (r.reason === 'taken') {
      setTakenNow(true);
      setPostErr('이미 있는 아이디예요 · 아래 버튼으로 이어서 쓸 수 있어요');
      return;
    }
    setPostErr(r.reason === 'offline' ? '연결이 잠시 끊겼어요 · 다시 눌러 주세요' : '계정을 만들지 못했어요');
  };
  return /*#__PURE__*/React.createElement("div", {
    className: "app"
  }, /*#__PURE__*/React.createElement("div", {
    className: "ob"
  }, /*#__PURE__*/React.createElement(MarkFace, null), /*#__PURE__*/React.createElement("h1", null, "\uB0B4 \uC544\uC774\uB514\uB97C \uC815\uD574 \uC8FC\uC138\uC694"), /*#__PURE__*/React.createElement("p", null, fromGuest ? `손님으로 쓰던 이름(${fromGuest.id})을 그대로 쓰거나 바꿔도 돼요. 계정이 생기면 ${fromGuest.host} 님을 친구 목록에 저장해 둘게요.` : '친구가 이 아이디로 나를 저장하고 연결을 요청해요.'), /*#__PURE__*/React.createElement("div", {
    className: "field"
  }, /*#__PURE__*/React.createElement("label", {
    htmlFor: "lf-signup"
  }, "\uB0B4 \uC544\uC774\uB514"), /*#__PURE__*/React.createElement("input", {
    id: "lf-signup",
    value: id,
    maxLength: 16,
    placeholder: "\uC608: minji",
    autoComplete: "off",
    autoCapitalize: "off",
    spellCheck: "false",
    autoFocus: true,
    onChange: e => setId(e.target.value),
    onKeyDown: e => {
      if (e.key === 'Enter') submit();
    }
  })), /*#__PURE__*/React.createElement("div", {
    className: 'err' + (st === 'ok' ? ' fine' : ''),
    role: "status"
  }, postErr || msg), st === 'taken' || takenNow ? /*#__PURE__*/React.createElement("button", {
    className: "cta",
    onClick: () => onDone(v)
  }, v, "(\uC73C)\uB85C \uC774\uC5B4\uC11C \uC4F0\uAE30") : /*#__PURE__*/React.createElement("button", {
    className: "cta",
    disabled: st !== 'ok' || pending,
    onClick: submit
  }, pending ? '만드는 중…' : '계정 만들기'), onCancel && /*#__PURE__*/React.createElement("button", {
    className: "ghost",
    onClick: onCancel
  }, "\uB3CC\uC544\uAC00\uAE30")));
}

/* ════════════════════════════════════════════════════════════════
 * 12. 친구 목록 (홈)
 * ════════════════════════════════════════════════════════════════ */
function Home({
  me,
  onConnect,
  onAccept,
  onSettings,
  onEnterRoom,
  onEnterJoined
}) {
  useSrvTick();
  const acct = Acct.get(me);
  const [add, setAdd] = useState('');
  const [addMsg, setAddMsg] = useState('');
  const [confirmDel, setConfirmDel] = useState(null);
  const room = acct.room || null;
  const roomSrv = room ? Srv.room(room.code) : null;
  const joined = Object.entries(acct.joined || {}).filter(([code, j]) => Srv.ticketState(code, j.ticket) !== 'no');
  useEffect(() => {
    if (room && !roomSrv && !Srv.isGone(room.code)) Srv.loadRoom(room.code);
    joined.forEach(([code]) => {
      if (!Srv.room(code) && !Srv.isGone(code)) Srv.loadRoom(code);
    });
  }, [!!roomSrv, joined.map(([c]) => c).join(',')]);
  const incoming = Srv.incoming(me).filter(q => !acct.contacts[q.from]);
  const doAdd = () => {
    const v = add.trim();
    const p = idProblem(v);
    if (p) return setAddMsg(p);
    if (v === me) return setAddMsg('내 아이디는 추가할 수 없어요');
    if (acct.contacts[v]) return setAddMsg('이미 저장한 친구예요');
    Acct.update(me, d => {
      d.contacts[v] = {
        addedAt: now()
      };
    });
    setAdd('');
    setAddMsg(Srv.exists(v) ? `${v} 님을 저장했어요 · 연결 요청을 보내 보세요` : `${v} 님을 저장했어요 · 아직 가입 전이라 가입하면 요청이 전달돼요`);
  };
  const remove = async id => {
    Acct.update(me, d => {
      delete d.contacts[id];
      if (d.lastConn && d.lastConn.peer === id) d.lastConn = null;
    });
    setConfirmDel(null);
    if (Srv.areFriends(me, id)) await Srv.unfriend(me, id);
    const q = Srv.between(me, id);
    if (q && q.status === 'pending' && q.from === me) await Srv.cancel(q.id, me);
  };
  const request = async id => {
    setAddMsg('');
    const r = await Srv.sendRequest(me, id);
    if (r.status === 'accepted' || r.status === 'friends') onConnect(id);else if (r.reason === 'offline') setAddMsg('연결이 잠시 끊겼어요 · 다시 눌러 주세요');else if (r.status === 'pending') setAddMsg(`${id} 님에게 연결 요청을 보냈어요`);else setAddMsg('요청을 보내지 못했어요 · 잠시 뒤 다시 시도해 주세요');
  };
  const ORDER = {
    wait: 0,
    friends: 1,
    incoming: 2,
    outgoing: 3,
    saved: 4,
    declined: 5
  };
  const rows = Object.keys(acct.contacts).map(id => {
    const st = contactState(me, id);
    const pres = presenceOf(me, id);
    return {
      id,
      st,
      pres,
      rank: st === 'friends' && pres === 'wait' ? 0 : ORDER[st] + (pres === 'off' ? .5 : 0)
    };
  }).sort((a, b) => a.rank - b.rank || a.id.localeCompare(b.id));
  return /*#__PURE__*/React.createElement("div", {
    className: "app"
  }, /*#__PURE__*/React.createElement("div", {
    className: "topbar"
  }, /*#__PURE__*/React.createElement("div", {
    className: "who"
  }, /*#__PURE__*/React.createElement("span", {
    className: "dot online"
  }), /*#__PURE__*/React.createElement("b", null, me)), /*#__PURE__*/React.createElement("span", {
    className: "ttl"
  }, "\uCE5C\uAD6C"), /*#__PURE__*/React.createElement("button", {
    className: "iconbtn",
    "aria-label": "\uC124\uC815",
    title: "\uC124\uC815",
    onClick: () => onSettings()
  }, Icon.sliders)), /*#__PURE__*/React.createElement("div", {
    className: "scroll"
  }, /*#__PURE__*/React.createElement("div", {
    className: "home-grid"
  }, /*#__PURE__*/React.createElement("div", {
    className: "home-main"
  }, /*#__PURE__*/React.createElement("section", {
    className: "list-sec"
  }, room ? /*#__PURE__*/React.createElement("div", {
    className: "card"
  }, /*#__PURE__*/React.createElement("div", {
    className: "card-h"
  }, /*#__PURE__*/React.createElement("span", null, "\uB0B4 \uBC29 \xB7 \uB9C1\uD06C \uCD08\uB300"), /*#__PURE__*/React.createElement("span", {
    className: "badge"
  }, roomSrv ? roomGuests(roomSrv).length ? `${roomGuests(roomSrv).length + 1}/4명` : '손님 없음' : '확인 중')), /*#__PURE__*/React.createElement("div", {
    className: "big mono"
  }, room.code), /*#__PURE__*/React.createElement("div", {
    className: "row wrap"
  }, /*#__PURE__*/React.createElement(ShareButton, {
    code: room.code,
    password: room.password
  }), /*#__PURE__*/React.createElement("button", {
    className: "pill ghost",
    onClick: () => onEnterRoom(room.code)
  }, "\uBC29\uC73C\uB85C \uB4E4\uC5B4\uAC00\uAE30"))) : /*#__PURE__*/React.createElement("button", {
    className: "rowc linkrow",
    onClick: () => onSettings('room')
  }, /*#__PURE__*/React.createElement("span", null, "\uBC29 \uB9CC\uB4E4\uACE0 \uB9C1\uD06C\uB85C \uCD08\uB300\uD558\uAE30"), /*#__PURE__*/React.createElement("span", {
    "aria-hidden": "true"
  }, "\u2192")), joined.map(([code, j]) => /*#__PURE__*/React.createElement("div", {
    key: code,
    className: "rowc"
  }, /*#__PURE__*/React.createElement("span", {
    className: "dot offline"
  }), /*#__PURE__*/React.createElement("div", {
    className: "nm"
  }, /*#__PURE__*/React.createElement("b", null, j.host, " \uB2D8\uC758 \uBC29"), /*#__PURE__*/React.createElement("span", null, "\uB9C1\uD06C\uB85C \uB4E4\uC5B4\uAC04 \uBC29 \xB7 \uBE44\uBC00\uBC88\uD638 \uC5C6\uC774 \uB2E4\uC2DC \uB4E4\uC5B4\uAC00\uC694")), /*#__PURE__*/React.createElement("button", {
    className: "pill ghost",
    onClick: () => onEnterJoined(code)
  }, "\uB4E4\uC5B4\uAC00\uAE30")))), incoming.length > 0 && /*#__PURE__*/React.createElement("section", {
    className: "list-sec"
  }, /*#__PURE__*/React.createElement("h2", null, "\uBC1B\uC740 \uC5F0\uACB0 \uC694\uCCAD"), incoming.map(q => /*#__PURE__*/React.createElement("div", {
    key: q.id,
    className: "rowc wait"
  }, /*#__PURE__*/React.createElement("span", {
    className: "dot online"
  }), /*#__PURE__*/React.createElement("div", {
    className: "nm"
  }, /*#__PURE__*/React.createElement("b", null, q.from), /*#__PURE__*/React.createElement("span", null, "\uC5F0\uACB0\uC744 \uC694\uCCAD\uD588\uC5B4\uC694 \xB7 \uC218\uB77D\uD558\uBA74 \uC11C\uB85C \uCE5C\uAD6C\uAC00 \uB3FC\uC694")), /*#__PURE__*/React.createElement("button", {
    className: "pill",
    onClick: () => onAccept(q)
  }, "\uC218\uB77D"), /*#__PURE__*/React.createElement("button", {
    className: "pill ghost",
    onClick: () => Srv.respond(q.id, me, false)
  }, "\uAC70\uC808")))), /*#__PURE__*/React.createElement("section", {
    className: "list-sec"
  }, /*#__PURE__*/React.createElement("h2", null, "\uCE5C\uAD6C ", rows.length ? rows.length : ''), rows.length === 0 && /*#__PURE__*/React.createElement("p", {
    className: "empty"
  }, "\uC544\uC9C1 \uC800\uC7A5\uD55C \uCE5C\uAD6C\uAC00 \uC5C6\uC5B4\uC694. \uC544\uB798\uC5D0 \uC544\uC774\uB514\uB97C \uB123\uC5B4 \uC800\uC7A5\uD558\uAC70\uB098, \uBC29\uC744 \uB9CC\uB4E4\uC5B4 \uB9C1\uD06C\uB85C \uCD08\uB300\uD574 \uBCF4\uC138\uC694."), rows.map(({
    id,
    st,
    pres
  }) => {
    const exists = Srv.exists(id);
    const label = st === 'friends' ? pres === 'wait' ? '나를 기다리는 중 · 바로 들어가요' : `친구 · 비밀번호 없이 연결${pres === 'on' ? ' · 접속 중' : pres === 'away' ? ' · 자리 비움' : ''}` : st === 'outgoing' ? `${exists ? '' : '가입 전 · '}수락 기다리는 중` : st === 'incoming' ? '나에게 연결을 요청했어요' : st === 'declined' ? '요청이 거절됐어요' : `${exists ? '' : '가입 전 · '}저장됨`;
    const q = st === 'incoming' || st === 'outgoing' ? Srv.between(me, id) : null;
    return /*#__PURE__*/React.createElement("div", {
      key: id,
      className: 'rowc' + (st === 'friends' && pres === 'wait' ? ' wait' : ''),
      "data-friend": id,
      "data-state": st
    }, /*#__PURE__*/React.createElement("span", {
      className: 'dot ' + (st !== 'friends' ? 'offline' : pres === 'off' ? 'offline' : pres === 'away' ? 'away' : 'online')
    }), /*#__PURE__*/React.createElement("div", {
      className: "nm"
    }, /*#__PURE__*/React.createElement("b", null, id), /*#__PURE__*/React.createElement("span", null, label)), st === 'friends' && /*#__PURE__*/React.createElement("button", {
      className: "pill",
      onClick: () => onConnect(id)
    }, pres === 'wait' ? '들어가기' : '연결'), st === 'incoming' && /*#__PURE__*/React.createElement("button", {
      className: "pill",
      onClick: () => onAccept(q)
    }, "\uC218\uB77D"), st === 'outgoing' && /*#__PURE__*/React.createElement("button", {
      className: "pill ghost",
      onClick: () => Srv.cancel(q.id, me)
    }, "\uC694\uCCAD \uCDE8\uC18C"), (st === 'saved' || st === 'declined') && /*#__PURE__*/React.createElement("button", {
      className: "pill ghost",
      onClick: () => request(id)
    }, "\uC5F0\uACB0 \uC694\uCCAD"), confirmDel === id ? /*#__PURE__*/React.createElement("button", {
      className: "pill ghost danger",
      onClick: () => remove(id)
    }, "\uC0AD\uC81C") : /*#__PURE__*/React.createElement("button", {
      className: "del",
      "aria-label": `${id} 삭제`,
      onClick: () => setConfirmDel(id)
    }, "\xD7"));
  })), /*#__PURE__*/React.createElement("section", {
    className: "list-sec"
  }, /*#__PURE__*/React.createElement("h2", null, "\uCE5C\uAD6C \uCD94\uAC00"), /*#__PURE__*/React.createElement("div", {
    className: "addrow"
  }, /*#__PURE__*/React.createElement("input", {
    id: "lf-add",
    value: add,
    maxLength: 16,
    placeholder: "\uCE5C\uAD6C \uC544\uC774\uB514",
    autoComplete: "off",
    autoCapitalize: "off",
    spellCheck: "false",
    onChange: e => {
      setAdd(e.target.value);
      setAddMsg('');
    },
    onKeyDown: e => {
      if (e.key === 'Enter') doAdd();
    },
    "aria-label": "\uCE5C\uAD6C \uC544\uC774\uB514"
  }), /*#__PURE__*/React.createElement("button", {
    className: "pill",
    onClick: doAdd,
    disabled: !add.trim()
  }, "\uC800\uC7A5")), addMsg && /*#__PURE__*/React.createElement("p", {
    className: "note",
    role: "status"
  }, addMsg)), /*#__PURE__*/React.createElement("p", {
    className: "empty foot"
  }, "\uD734\uB300\uD3F0\uACFC \uB178\uD2B8\uBD81 \uC5B4\uB514\uC11C\uB4E0 \uAC19\uC740 \uC544\uC774\uB514\uB85C \uB4E4\uC5B4\uC624\uBA74 \uCE5C\uAD6C \uBAA9\uB85D\uC774 \uADF8\uB300\uB85C \uC774\uC5B4\uC838\uC694. \uB9C1\uD06C\uB97C \uBC1B\uC740 \uC0AC\uB78C\uC740 \uBE44\uBC00\uBC88\uD638\uB9CC \uB123\uC73C\uBA74 \uB3FC\uC694.")), /*#__PURE__*/React.createElement("aside", {
    className: "home-aside"
  }, /*#__PURE__*/React.createElement(MarkFace, null), /*#__PURE__*/React.createElement("div", {
    className: "aside-note"
  }, /*#__PURE__*/React.createElement("b", null, "\uD734\uB300\uD3F0"), /*#__PURE__*/React.createElement("span", null, "Safari\xB7Chrome\uC5D0\uC11C \uACF5\uC720 \u2192 \uD648 \uD654\uBA74\uC5D0 \uCD94\uAC00\uD558\uBA74 \uC571\uCC98\uB7FC \uC5F4\uB824\uC694.")), /*#__PURE__*/React.createElement("div", {
    className: "aside-note"
  }, /*#__PURE__*/React.createElement("b", null, "\uB178\uD2B8\uBD81"), /*#__PURE__*/React.createElement("span", null, "1\u20135 \uC2A4\uD0EC\uD504 \xB7 B S O F T \uD45C\uC815 \xB7 Enter \uD55C \uC904 \xB7 D \uD328\uB110 \xB7 Esc \uB2EB\uAE30")), /*#__PURE__*/React.createElement("div", {
    className: "aside-note"
  }, /*#__PURE__*/React.createElement("b", null, "\uCD08\uB300"), /*#__PURE__*/React.createElement("span", null, "\uBC29\uC744 \uB9CC\uB4E4\uACE0 \uB9C1\uD06C\xB7\uBE44\uBC00\uBC88\uD638\uB97C \uBCF4\uB0B4\uBA74 \uC0C1\uB300\uB294 \uB9C1\uD06C\uB9CC \uB204\uB974\uBA74 \uB4E4\uC5B4\uC640\uC694.")), /*#__PURE__*/React.createElement(LinkState, null)))));
}

/* ════════════════════════════════════════════════════════════════
 * 13. 설정 — 내 아이디 / 방 설정 / 테스트 상태
 * ════════════════════════════════════════════════════════════════ */
function RoomSettings({
  me,
  onEnterRoom
}) {
  useSrvTick(false);
  const acct = Acct.get(me);
  const room = acct.room || null;
  const srvRoom = room ? Srv.room(room.code) : null;
  const [pw, setPw] = useState('');
  const [hint, setHint] = useState('');
  const [err, setErr] = useState('');
  const [editing, setEditing] = useState(false);
  const [showPw, setShowPw] = useState(false);
  const [confirmDel, setConfirmDel] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (room && !srvRoom && !Srv.isGone(room.code)) Srv.loadRoom(room.code);
  }, [!!srvRoom]);
  const okPw = s => s.length >= 4 && s.length <= 20;
  const create = async () => {
    const p = pw.trim(),
      h = hint.trim();
    if (!okPw(p)) return setErr('비밀번호는 4–20자로 정해 주세요');
    if (busy) return;
    setBusy(true);
    const r = await Srv.createRoom(me, p, h);
    setBusy(false);
    if (!r.ok) return setErr(r.reason === 'offline' ? '연결이 잠시 끊겼어요 · 다시 눌러 주세요' : r.reason === 'no-account' ? '계정을 먼저 만들어 주세요' : '방을 만들지 못했어요 · 다시 시도해 주세요');
    Acct.update(me, d => {
      d.room = {
        code: r.code,
        password: p,
        hint: h,
        createdAt: now()
      };
    });
    setPw('');
    setHint('');
    setErr('');
  };
  const save = async () => {
    const p = pw.trim(),
      h = hint.trim();
    if (!okPw(p)) return setErr('비밀번호는 4–20자로 정해 주세요');
    if (busy) return;
    setBusy(true);
    const r = await Srv.updateRoom(room.code, me, {
      password: p,
      hint: h
    });
    setBusy(false);
    if (!r.ok) return setErr('저장하지 못했어요 · 다시 시도해 주세요');
    Acct.update(me, d => {
      d.room = {
        ...d.room,
        password: p,
        hint: h
      };
    });
    setEditing(false);
    setErr('');
  };
  const remove = async () => {
    const code = room.code;
    const r = await Srv.deleteRoom(code, me);
    setConfirmDel(false);
    if (r.ok || r.reason === 'missing') {
      clearLocalRoom(me, code);
      setErr('');
    } // 이미 닫힌 방이어도 카드는 비움
    else setErr('방을 없애지 못했어요 · 연결을 확인하고 다시 눌러 주세요');
  };
  if (!room || editing) {
    return /*#__PURE__*/React.createElement("div", {
      className: "card"
    }, !room && /*#__PURE__*/React.createElement("p", {
      className: "note"
    }, "\uBC29\uC744 \uB9CC\uB4E4\uACE0 \uBE44\uBC00\uBC88\uD638\uB97C \uC815\uD558\uBA74 \uB9C1\uD06C\uC640 \uBE44\uBC00\uBC88\uD638\uB97C \uD55C \uBC88\uC5D0 \uBCF5\uC0AC\uD574\uC11C \uBCF4\uB0BC \uC218 \uC788\uC5B4\uC694. \uACC4\uC815\uC774 \uC5C6\uB294 \uC0AC\uB78C\uB3C4 \uB9C1\uD06C\uB85C \uB4E4\uC5B4\uC640\uC694. \uBC29\uC7A5\uAE4C\uC9C0 \uB124 \uBA85(\uC190\uB2D8 \uC138 \uBA85)\uAE4C\uC9C0 \uD568\uAED8\uD560 \uC218 \uC788\uC5B4\uC694."), /*#__PURE__*/React.createElement("div", {
      className: "field2"
    }, /*#__PURE__*/React.createElement("label", {
      htmlFor: "lf-room-pw"
    }, "\uBC29 \uBE44\uBC00\uBC88\uD638"), /*#__PURE__*/React.createElement("input", {
      id: "lf-room-pw",
      value: pw,
      maxLength: 20,
      placeholder: "4\u201320\uC790",
      autoComplete: "off",
      spellCheck: "false",
      onChange: e => {
        setPw(e.target.value);
        setErr('');
      }
    })), /*#__PURE__*/React.createElement("button", {
      className: "chip",
      onClick: () => {
        setPw(String(1000 + (Math.random() * 9000 | 0)));
        setErr('');
      }
    }, "\uC22B\uC790 4\uC790\uB9AC \uB9CC\uB4E4\uAE30"), /*#__PURE__*/React.createElement("div", {
      className: "field2"
    }, /*#__PURE__*/React.createElement("label", {
      htmlFor: "lf-room-hint"
    }, "\uD78C\uD2B8 (\uC120\uD0DD \xB7 \uD2C0\uB838\uC744 \uB54C \uBCF4\uC5EC \uC918\uC694)"), /*#__PURE__*/React.createElement("input", {
      id: "lf-room-hint",
      value: hint,
      maxLength: 30,
      placeholder: "\uC608: \uC6B0\uB9AC \uCC98\uC74C \uAC04 \uCE74\uD398 \uBC88\uC9C0",
      autoComplete: "off",
      onChange: e => setHint(e.target.value)
    })), /*#__PURE__*/React.createElement("div", {
      className: "err",
      role: "alert"
    }, err), /*#__PURE__*/React.createElement("div", {
      className: "row"
    }, /*#__PURE__*/React.createElement("button", {
      className: "btn on wide",
      disabled: busy,
      onClick: room ? save : create
    }, busy ? '저장하는 중…' : room ? '저장' : '방 만들기'), room && /*#__PURE__*/React.createElement("button", {
      className: "btn",
      onClick: () => {
        setEditing(false);
        setErr('');
      }
    }, "\uCDE8\uC18C")));
  }
  return /*#__PURE__*/React.createElement("div", {
    className: "card"
  }, /*#__PURE__*/React.createElement("div", {
    className: "kv"
  }, /*#__PURE__*/React.createElement("span", null, "\uBC29 \uCF54\uB4DC"), /*#__PURE__*/React.createElement("b", {
    className: "mono",
    id: "lf-room-code"
  }, room.code), /*#__PURE__*/React.createElement("span", null, "\uBE44\uBC00\uBC88\uD638"), /*#__PURE__*/React.createElement("b", null, /*#__PURE__*/React.createElement("span", {
    className: "mono"
  }, showPw ? room.password : '•'.repeat(room.password.length)), " ", /*#__PURE__*/React.createElement("button", {
    className: "link",
    onClick: () => setShowPw(!showPw)
  }, showPw ? '가리기' : '보기')), /*#__PURE__*/React.createElement("span", null, "\uD78C\uD2B8"), /*#__PURE__*/React.createElement("b", null, room.hint || '없음'), /*#__PURE__*/React.createElement("span", null, "\uC190\uB2D8"), /*#__PURE__*/React.createElement("b", null, srvRoom ? roomGuests(srvRoom).length ? `${roomGuests(srvRoom).map(g => g.id).join(', ')} · ${roomGuests(srvRoom).length}/3` : '비어 있음 · 0/3' : '확인 중')), /*#__PURE__*/React.createElement("div", {
    className: "row"
  }, /*#__PURE__*/React.createElement(ShareButton, {
    code: room.code,
    password: room.password,
    cta: true
  })), /*#__PURE__*/React.createElement("div", {
    className: "row"
  }, /*#__PURE__*/React.createElement("button", {
    className: "btn",
    onClick: () => onEnterRoom(room.code)
  }, "\uBC29\uC73C\uB85C \uB4E4\uC5B4\uAC00\uAE30"), /*#__PURE__*/React.createElement("button", {
    className: "btn",
    onClick: () => {
      setPw(room.password);
      setHint(room.hint || '');
      setEditing(true);
    }
  }, "\uBE44\uBC00\uBC88\uD638 \uBC14\uAFB8\uAE30"), srvRoom && roomGuests(srvRoom).length > 0 && /*#__PURE__*/React.createElement("button", {
    className: "btn",
    onClick: () => Srv.kick(room.code, me)
  }, "\uC190\uB2D8 \uBAA8\uB450 \uB0B4\uBCF4\uB0B4\uAE30"), confirmDel ? /*#__PURE__*/React.createElement("button", {
    className: "btn danger",
    onClick: remove
  }, "\uC815\uB9D0 \uC5C6\uC568\uAC8C\uC694") : /*#__PURE__*/React.createElement("button", {
    className: "btn danger",
    onClick: () => setConfirmDel(true)
  }, "\uBC29 \uC5C6\uC560\uAE30")), err && /*#__PURE__*/React.createElement("p", {
    className: "note",
    role: "alert"
  }, err));
}
function Settings({
  me,
  focus,
  onBack,
  onSwitch,
  onNewAccount,
  onLogout,
  onEnterRoom
}) {
  useSrvTick(false);
  const acct = Acct.get(me);
  const info = Srv.account(me);
  const friendCount = Object.keys(acct.contacts).filter(id => Srv.areFriends(me, id)).length;
  useEffect(() => {
    if (focus) {
      const el = document.getElementById('lf-sec-' + focus);
      el && el.scrollIntoView({
        block: 'start'
      });
    }
  }, []);
  return /*#__PURE__*/React.createElement("div", {
    className: "app"
  }, /*#__PURE__*/React.createElement("div", {
    className: "topbar"
  }, /*#__PURE__*/React.createElement("button", {
    className: "iconbtn",
    "aria-label": "\uCE5C\uAD6C \uBAA9\uB85D\uC73C\uB85C",
    onClick: onBack
  }, Icon.back), /*#__PURE__*/React.createElement("span", {
    className: "ttl"
  }, "\uC124\uC815"), /*#__PURE__*/React.createElement("span", {
    className: "iconbtn",
    "aria-hidden": "true"
  })), /*#__PURE__*/React.createElement("div", {
    className: "scroll"
  }, /*#__PURE__*/React.createElement("section", {
    className: "list-sec"
  }, /*#__PURE__*/React.createElement("h2", null, "\uB0B4 \uC544\uC774\uB514"), /*#__PURE__*/React.createElement("div", {
    className: "card"
  }, /*#__PURE__*/React.createElement("div", {
    className: "big"
  }, me), /*#__PURE__*/React.createElement("p", {
    className: "note"
  }, info && info.createdAt ? `${fmtDate(info.createdAt)}에 만듦 · ` : '', "\uC11C\uB85C \uCE5C\uAD6C ", friendCount, "\uBA85 \xB7 \uC800\uC7A5 ", Object.keys(acct.contacts).length, "\uBA85"), /*#__PURE__*/React.createElement("div", {
    className: "row"
  }, /*#__PURE__*/React.createElement("button", {
    className: "btn",
    onClick: onSwitch
  }, "\uACC4\uC815 \uC804\uD658"), /*#__PURE__*/React.createElement("button", {
    className: "btn",
    onClick: onNewAccount
  }, "\uC0C8 \uACC4\uC815 \uB9CC\uB4E4\uAE30"), /*#__PURE__*/React.createElement("button", {
    className: "btn",
    onClick: onLogout
  }, "\uB85C\uADF8\uC544\uC6C3")))), /*#__PURE__*/React.createElement("section", {
    className: "list-sec",
    id: "lf-sec-room"
  }, /*#__PURE__*/React.createElement("h2", null, "\uBC29 \uC124\uC815 \xB7 \uB9C1\uD06C \uCD08\uB300"), /*#__PURE__*/React.createElement(RoomSettings, {
    me: me,
    onEnterRoom: onEnterRoom
  })), /*#__PURE__*/React.createElement("section", {
    className: "list-sec",
    id: "lf-sec-sim"
  }, /*#__PURE__*/React.createElement("h2", null, "\uC5F0\uACB0 \uC0C1\uD0DC \xB7 \uB3D9\uAE30\uD654"), /*#__PURE__*/React.createElement(LinkState, null))));
}

/* ════════════════════════════════════════════════════════════════
 * 14. 링크로 입장 — 방 확인 → 비밀번호 → 이름 → 입장
 * ════════════════════════════════════════════════════════════════ */
function Join({
  initialCode,
  session,
  onJoined,
  onHostEnter,
  onCancel
}) {
  useSrvTick();
  const [code, setCode] = useState(initialCode || '');
  const [codeIn, setCodeIn] = useState('');
  const [pw, setPw] = useState('');
  const [fail, setFail] = useState(null);
  const [pass, setPass] = useState(null);
  const [name, setName] = useState('');
  const [nameErr, setNameErr] = useState('');
  const [asGuest, setAsGuest] = useState(false);
  const [nudge, setNudge] = useState(0);
  const [busy, setBusy] = useState(false);
  const [lockUntil, setLockUntil] = useState(0);
  const [takeover, setTakeover] = useState(false);
  const [, tick] = useState(0);
  const room = code ? Srv.room(code) : null;
  const gone = code ? Srv.isGone(code) : false;
  const acctId = session && session.kind === 'acct' ? session.id : null;
  useEffect(() => {
    if (!code || room || gone) return;
    Srv.loadRoom(code);
  }, [code, !!room, gone]);
  useEffect(() => {
    if (!lockUntil) return;
    const t = setInterval(() => tick(x => x + 1), 500);
    return () => clearInterval(t);
  }, [lockUntil]);
  const submitCode = () => {
    const c = parseJoin(codeIn) || codeIn.trim().toLowerCase().replace(/[^a-z0-9]/g, '');
    if (c.length < 4) return;
    setCode(c);
    setFail(null);
    setPass(null);
  };
  const tryPw = async () => {
    if (!pw || lockUntil || busy) return;
    setBusy(true);
    const r = await Srv.tryPassword(code, pw, CLIENT);
    setBusy(false);
    setPw('');
    if (r.ok) {
      setPass(r.pass);
      setFail(null);
      // 소식이 끊긴 이전 손님 자리를 이어받는 경우(같은 사람이 다른 기기로 옮겨 옴): 이전 이름을 미리 채움
      const gs = roomGuests(r.room || room);
      const g = gs.length === 1 ? gs[0] : null;
      if (!name && g && g.id && g.id !== (room && room.host)) setName(g.id);
      return;
    }
    setNudge(n => n + 1);
    if (r.reason === 'wrong') setFail({
      left: r.left
    });else if (r.reason === 'locked') {
      setFail({
        locked: true
      });
      if (r.until) setLockUntil(r.until);
    } else if (r.reason === 'full') setFail({
      full: true,
      pass: r.canTakeover ? r.pass : null,
      who: r.guestId || '',
      atCapacity: !!r.atCapacity
    });else if (r.reason === 'offline') setFail({
      offline: true
    });else if (r.reason === 'missing') setFail({
      missing: true
    });
  };
  const enter = async (id, isAccount) => {
    const v = (id || '').trim();
    const p = idProblem(v);
    if (p) return setNameErr(p);
    if (v === room.host) return setNameErr('방장과 다른 이름을 써 주세요');
    if (busy) return;
    setBusy(true);
    const r = await Srv.claim(code, pass, v, CLIENT, isAccount, takeover);
    setBusy(false);
    if (r.ok) return onJoined({
      id: v,
      code,
      ticket: r.ticket,
      seat: r.seat,
      host: room.host,
      isAccount
    });
    if (r.reason === 'expired') {
      setPass(null);
      setFail({
        expired: true
      });
    } else if (r.reason === 'same') setNameErr('방장과 다른 이름을 써 주세요');else if (r.reason === 'name-taken') {
      setPass(r.canTakeover ? pass : null);
      setTakeover(!!r.canTakeover);
      setNameErr(`${r.guestId} 님이 이미 그 이름으로 있어요 · 다른 이름을 쓰거나, 같은 사람이면 이어서 들어가기`);
    } else if (r.reason === 'offline') setNameErr('연결이 잠시 끊겼어요 · 다시 눌러 주세요');else if (r.reason === 'bad-name') setNameErr('이름은 2–16자로 써 주세요');else if (r.reason === 'full') {
      setFail({
        full: true,
        atCapacity: !!r.atCapacity,
        pass: r.canTakeover ? pass : null,
        who: r.guestId || ''
      });
      setPass(null);
      setTakeover(false);
    } // (통과권은 그대로 → 이어받기에 씀)
    else {
      setPass(null);
      setFail({
        expired: true
      });
    }
  };

  // 같은 사람이 다른 기기(카톡 인앱 → 사파리 등)로 옮겨 온 경우: 비밀번호는 이미 확인됨 → 이 기기로 이어받기
  const takeOver = () => {
    if (!fail || !fail.pass) return;
    setPass(fail.pass);
    setTakeover(true);
    if (!name && fail.who) setName(fail.who);
    setFail(null);
  };
  const wrap = body => /*#__PURE__*/React.createElement("div", {
    className: "app"
  }, /*#__PURE__*/React.createElement("div", {
    className: "ob"
  }, /*#__PURE__*/React.createElement(MarkFace, null), body));
  const back = /*#__PURE__*/React.createElement("button", {
    className: "ghost",
    onClick: onCancel
  }, "\uB3CC\uC544\uAC00\uAE30");
  if (!code) return wrap(/*#__PURE__*/React.createElement(React.Fragment, null, /*#__PURE__*/React.createElement("h1", null, "\uCD08\uB300\uBC1B\uC740 \uBC29\uC5D0 \uB4E4\uC5B4\uAC00\uC694"), /*#__PURE__*/React.createElement("p", null, "\uBC1B\uC740 \uB9C1\uD06C\uB97C \uADF8\uB300\uB85C \uBD99\uC5EC \uB123\uAC70\uB098 \uBC29 \uCF54\uB4DC 6\uC790\uB9AC\uB97C \uC785\uB825\uD574\uC694."), /*#__PURE__*/React.createElement("div", {
    className: "field"
  }, /*#__PURE__*/React.createElement("label", {
    htmlFor: "lf-join-code"
  }, "\uBC29 \uCF54\uB4DC \uB610\uB294 \uB9C1\uD06C"), /*#__PURE__*/React.createElement("input", {
    id: "lf-join-code",
    value: codeIn,
    placeholder: "\uC608: k7m2q9",
    autoComplete: "off",
    autoCapitalize: "off",
    spellCheck: "false",
    autoFocus: true,
    onChange: e => setCodeIn(e.target.value),
    onKeyDown: e => {
      if (e.key === 'Enter') submitCode();
    }
  })), /*#__PURE__*/React.createElement("button", {
    className: "cta",
    disabled: !codeIn.trim(),
    onClick: submitCode
  }, "\uB2E4\uC74C"), back));
  if (!room && gone) return wrap(/*#__PURE__*/React.createElement(React.Fragment, null, /*#__PURE__*/React.createElement("h1", null, "\uC5C6\uB294 \uBC29\uC774\uC5D0\uC694"), /*#__PURE__*/React.createElement("p", null, "\uB9C1\uD06C\uAC00 \uBC14\uB00C\uC5C8\uAC70\uB098 \uBC29\uC7A5\uC774 \uBC29\uC744 \uC5C6\uC574\uC744 \uC218 \uC788\uC5B4\uC694. \uBC29\uC7A5\uC5D0\uAC8C \uC0C8 \uB9C1\uD06C\uB97C \uBC1B\uC544 \uC8FC\uC138\uC694."), /*#__PURE__*/React.createElement("button", {
    className: "btn",
    onClick: () => {
      setCode('');
      setCodeIn('');
    }
  }, "\uB2E4\uB978 \uCF54\uB4DC \uC785\uB825"), back));
  if (!room) return wrap(/*#__PURE__*/React.createElement(React.Fragment, null, /*#__PURE__*/React.createElement("h1", null, "\uBC29\uC744 \uD655\uC778\uD558\uB294 \uC911\u2026"), /*#__PURE__*/React.createElement("p", null, "\uC7A0\uC2DC\uB9CC \uAE30\uB2E4\uB824 \uC8FC\uC138\uC694."), back));
  if (acctId && room.host === acctId) return wrap(/*#__PURE__*/React.createElement(React.Fragment, null, /*#__PURE__*/React.createElement("h1", null, "\uB0B4\uAC00 \uB9CC\uB4E0 \uBC29\uC774\uC5D0\uC694"), /*#__PURE__*/React.createElement("p", null, "\uBC29\uC5D0 \uB4E4\uC5B4\uAC00\uC11C \uC190\uB2D8\uC744 \uAE30\uB2E4\uB9B4 \uC218 \uC788\uC5B4\uC694."), /*#__PURE__*/React.createElement("button", {
    className: "cta",
    onClick: () => onHostEnter(code)
  }, "\uBC29\uC73C\uB85C \uB4E4\uC5B4\uAC00\uAE30"), back));
  if (!pass) {
    const sec = lockUntil ? Math.max(1, Math.ceil((lockUntil - now()) / 1000)) : 0;
    return wrap(/*#__PURE__*/React.createElement(React.Fragment, null, /*#__PURE__*/React.createElement("h1", null, room.host, " \uB2D8\uC758 \uBC29"), /*#__PURE__*/React.createElement("p", null, "\uBC29\uC7A5\uC774 \uC54C\uB824 \uC900 \uBE44\uBC00\uBC88\uD638\uB97C \uC785\uB825\uD558\uBA74 \uB4E4\uC5B4\uAC00\uC694."), /*#__PURE__*/React.createElement("div", {
      className: 'field' + (nudge ? ' nudge' : ''),
      key: 'pw' + nudge
    }, /*#__PURE__*/React.createElement("label", {
      htmlFor: "lf-join-pw"
    }, "\uBC29 \uBE44\uBC00\uBC88\uD638"), /*#__PURE__*/React.createElement("input", {
      id: "lf-join-pw",
      type: "password",
      value: pw,
      maxLength: 20,
      placeholder: "\uBE44\uBC00\uBC88\uD638",
      autoComplete: "off",
      autoFocus: true,
      disabled: !!lockUntil,
      onChange: e => setPw(e.target.value),
      onKeyDown: e => {
        if (e.key === 'Enter') tryPw();
      }
    })), /*#__PURE__*/React.createElement("div", {
      className: "err",
      role: "status",
      id: "lf-join-msg"
    }, lockUntil ? `여러 번 틀려서 잠시 잠겼어요 · ${sec}초 뒤에 다시 시도해 주세요` : fail && fail.expired ? '시간이 지나서 비밀번호를 다시 확인할게요' : fail && fail.full ? fail.atCapacity ? '방이 가득 찼어요 (4/4) · 자리가 나면 다시 시도해 주세요' : fail.pass ? `${fail.who ? fail.who + ' 님이 ' : ''}이미 다른 기기에서 들어와 있어요` : '지금은 네 명이 이어져 있어요 · 자리가 나면 다시 시도해 주세요' : fail && fail.missing ? '방이 없어졌어요 · 방장에게 새 링크를 받아 주세요' : fail && fail.offline ? '연결이 잠시 끊겼어요 · 다시 눌러 주세요' : fail && fail.left != null ? `비밀번호가 맞지 않아요 · 남은 시도 ${fail.left}회` : ''), fail && room.hint && !fail.full ? /*#__PURE__*/React.createElement("p", {
      className: "hintline",
      id: "lf-join-hint"
    }, "\uD78C\uD2B8: ", room.hint) : null, fail && fail.full && fail.pass && !fail.atCapacity && /*#__PURE__*/React.createElement("button", {
      className: "btn",
      onClick: takeOver
    }, "\uAE30\uC874 \uC5F0\uACB0 \uB04A\uACE0 \uC774 \uAE30\uAE30\uB85C \uB4E4\uC5B4\uAC00\uAE30"), /*#__PURE__*/React.createElement("button", {
      className: "cta",
      disabled: !pw || !!lockUntil || busy,
      onClick: tryPw
    }, "\uC785\uC7A5"), back));
  }
  const localAccts = Mine.list().filter(id => id !== room.host && id !== acctId && !Hub.inUse('acct:' + id));
  return wrap(/*#__PURE__*/React.createElement(React.Fragment, null, /*#__PURE__*/React.createElement("h1", null, takeover ? '이 기기로 이어서 들어가요' : '어떤 이름으로 들어갈까요?'), takeover && /*#__PURE__*/React.createElement("p", null, "\uB4E4\uC5B4\uAC00\uBA74 \uB2E4\uB978 \uAE30\uAE30\uC758 \uC5F0\uACB0\uC740 \uB04A\uAE30\uACE0, \uADF8 \uAE30\uAE30\uC5D0\uB294 '\uB2E4\uB978 \uAE30\uAE30\uC5D0\uC11C \uB4E4\uC5B4\uC654\uC5B4\uC694'\uB77C\uACE0 \uBCF4\uC5EC\uC694."), acctId && !asGuest ? /*#__PURE__*/React.createElement(React.Fragment, null, /*#__PURE__*/React.createElement("p", null, acctId, " \uACC4\uC815\uC73C\uB85C \uB4E4\uC5B4\uAC00\uC694. \uB4E4\uC5B4\uAC04 \uB4A4 ", room.host, " \uB2D8\uC5D0\uAC8C \uCE5C\uAD6C \uC694\uCCAD\uC744 \uBCF4\uB0B4\uBA74 \uB2E4\uC74C\uBD80\uD130 \uBE44\uBC00\uBC88\uD638 \uC5C6\uC774 \uC774\uC5B4\uC838\uC694."), /*#__PURE__*/React.createElement("div", {
    className: "err",
    role: "alert"
  }, nameErr), /*#__PURE__*/React.createElement("button", {
    className: "cta",
    onClick: () => enter(acctId, true)
  }, acctId, "(\uC73C)\uB85C \uC785\uC7A5"), /*#__PURE__*/React.createElement("button", {
    className: "ghost",
    onClick: () => setAsGuest(true)
  }, "\uC190\uB2D8 \uC774\uB984\uC73C\uB85C \uB4E4\uC5B4\uAC00\uAE30")) : /*#__PURE__*/React.createElement(React.Fragment, null, /*#__PURE__*/React.createElement("p", null, "\uACC4\uC815\uC774 \uC5C6\uC5B4\uB3C4 \uB3FC\uC694. ", room.host, " \uB2D8 \uD654\uBA74\uC5D0 \uC774 \uC774\uB984\uC774 \uBCF4\uC5EC\uC694. \uB098\uC911\uC5D0 \uACC4\uC815\uC744 \uB9CC\uB4E4\uBA74 \uCE5C\uAD6C\uB85C \uB4F1\uB85D\uD560 \uC218 \uC788\uC5B4\uC694."), /*#__PURE__*/React.createElement("div", {
    className: "field"
  }, /*#__PURE__*/React.createElement("label", {
    htmlFor: "lf-join-name"
  }, "\uB0B4 \uC774\uB984"), /*#__PURE__*/React.createElement("input", {
    id: "lf-join-name",
    value: name,
    maxLength: 16,
    placeholder: "\uC608: sora",
    autoComplete: "off",
    autoCapitalize: "off",
    spellCheck: "false",
    autoFocus: true,
    onChange: e => {
      setName(e.target.value);
      setNameErr('');
    },
    onKeyDown: e => {
      if (e.key === 'Enter') enter(name, false);
    }
  })), localAccts.length > 0 && /*#__PURE__*/React.createElement("div", {
    className: "chips"
  }, localAccts.map(id => /*#__PURE__*/React.createElement("button", {
    key: id,
    className: "chip",
    onClick: () => enter(id, true)
  }, "\uACC4\uC815 ", id, "(\uC73C)\uB85C"))), /*#__PURE__*/React.createElement("div", {
    className: "err",
    role: "alert"
  }, nameErr), /*#__PURE__*/React.createElement("button", {
    className: "cta",
    disabled: !name.trim(),
    onClick: () => enter(name, false)
  }, "\uC785\uC7A5")), back));
}

/* ════════════════════════════════════════════════════════════════
 * 15. 앱 루트 — 신원(탭별) + 화면 라우팅 + 수락 감지
 * ════════════════════════════════════════════════════════════════ */
function sessionValid(s) {
  if (!s) return false;
  if (s.kind === 'acct') return !Srv.ready() || Srv.exists(s.id);
  const g = Guests.get(s.code);
  return !!(g && g.id === s.id && Srv.ticketState(s.code, g.ticket) !== 'no');
}
function connValid(me, lc) {
  if (!lc) return false;
  if (lc.kind === 'friend') return Srv.friendState(me, lc.peer) !== 'not';
  if (lc.role === 'host') return !Srv.isGone(lc.code);
  const j = Acct.get(me).joined[lc.code];
  return !!(j && Srv.ticketState(lc.code, j.ticket) !== 'no');
}
const EXIT_MSG = {
  unfriended: '친구 연결이 해제됐어요',
  'room-gone': '방이 없어졌어요',
  kicked: '방에서 나오게 됐어요',
  left: '방에서 나왔어요',
  deleted: '방을 없앴어요',
  moved: '다른 기기에서 들어와 이 연결이 끊겼어요'
};
function clearHash() {
  try {
    if (location.hash) location.hash = '';
  } catch (e) {}
}

/* 창(탭)마다 따로 기억하는 '지금 연결'
 * 계정의 마지막 연결(Acct.lastConn)은 이 기기 공통이라, 창 두 개를 서로 다른 방에 열어 두면
 * 나중에 연 창의 방으로 덮어써져 새로고침할 때 엉뚱한 방으로 들어갑니다.
 * 그래서 이 창(sessionStorage)이 마지막으로 쓰던 연결을 먼저 보고, 없으면 계정의 마지막 연결을 씁니다. */
const tabConnKey = id => 'lf.v2.tabconn.' + id;
const tabConn = id => id ? sstore.get(tabConnKey(id), null) : null;
const setTabConn = (id, conn) => {
  if (!id) return;
  if (conn) sstore.set(tabConnKey(id), conn);else sstore.del(tabConnKey(id));
};
function App() {
  const [boot, setBoot] = useState(false);
  const [session, setSessionState] = useState(null);
  const [screen, setScreen] = useState({
    name: 'blank'
  });
  const [toast, setToast] = useState(null);
  const tickV = useSrvTick();
  const sessRef = useRef(null);
  sessRef.current = session;
  const screenRef = useRef(screen);
  screenRef.current = screen;
  const notified = useRef(new Set());
  const say = text => setToast({
    id: rid(),
    text
  });
  const go = (name, params = {}) => setScreen({
    name,
    ...params
  });
  const setSession = s => {
    setSessionState(s);
    sessRef.current = s;
    if (s && s.kind === 'acct' && s.id) Mine.add(s.id);
    if (s) {
      sstore.set(KEYS.session, s);
      store.set(KEYS.last, s);
    } else sstore.del(KEYS.session);
    Hub.set({
      ident: identKey(s),
      id: s && s.kind === 'acct' ? s.id : null
    });
  };
  const enterConn = (me, conn) => {
    if (sessRef.current && sessRef.current.kind === 'acct') {
      const lc = conn.kind === 'friend' ? {
        kind: 'friend',
        peer: conn.peer
      } : {
        kind: 'room',
        code: conn.code,
        role: conn.role
      };
      setTabConn(me, lc); // 이 창의 연결 (창마다 따로)
      Acct.update(me, d => {
        d.lastConn = lc;
      }); // 이 기기의 마지막 연결 (다음에 새 창을 열 때)
    }
    go('main', {
      conn
    });
  };
  const connFromLast = (me, lc) => {
    if (lc.kind === 'friend') return {
      kind: 'friend',
      peer: lc.peer
    };
    if (lc.role === 'host') return {
      kind: 'room',
      code: lc.code,
      role: 'host'
    };
    const j = Acct.get(me).joined[lc.code] || {};
    return {
      kind: 'room',
      code: lc.code,
      role: 'guest',
      ticket: j.ticket,
      seat: j.seat
    };
  };
  // 이 창에서 마지막으로 쓰던 연결 → 없으면 계정의 마지막 연결
  const lastConnFor = id => {
    const tab = tabConn(id);
    if (tab && connValid(id, tab)) return tab;
    if (tab) setTabConn(id, null);
    const lc = Acct.get(id).lastConn;
    return lc && connValid(id, lc) ? lc : null;
  };
  const routeAccount = id => {
    const lc = lastConnFor(id);
    if (lc) {
      const w = channelOf(id, connFromLast(id, lc));
      // 다른 창이 이미 그 방에 있으면 이 창은 방으로 끌고 들어가지 않고 계정 홈으로 (방 두 개를 창 두 개로)
      if (!Hub.inUse('acct:' + id, w)) {
        sessRef.current = {
          kind: 'acct',
          id
        };
        return enterConn(id, connFromLast(id, lc));
      }
    }
    go('home');
  };
  const routeSession = s => {
    if (s.kind === 'acct') return routeAccount(s.id);
    const g = Guests.get(s.code);
    go('main', {
      conn: {
        kind: 'room',
        code: s.code,
        role: 'guest',
        ticket: g.ticket,
        seat: g.seat
      }
    });
  };
  const useAccount = id => {
    const s = {
      kind: 'acct',
      id
    };
    setSession(s);
    sessRef.current = s;
    Srv.start(id);
    routeAccount(id);
  };
  const routeJoin = async (code, sess) => {
    if (!Srv.room(code) && !Srv.isGone(code)) await Srv.loadRoom(code);
    const r = Srv.room(code);
    if (sess && sess.kind === 'acct') {
      setSession(sess);
      sessRef.current = sess;
      if (r && r.host === sess.id) return enterConn(sess.id, {
        kind: 'room',
        code,
        role: 'host'
      });
      const j = Acct.get(sess.id).joined[code];
      if (j && Srv.ticketState(code, j.ticket) !== 'no') return enterConn(sess.id, {
        kind: 'room',
        code,
        role: 'guest',
        ticket: j.ticket,
        seat: j.seat
      });
    }
    if (sess && sess.kind === 'guest' && sess.code === code && sessionValid(sess)) {
      setSession(sess);
      return routeSession(sess);
    }
    const g = Guests.get(code);
    if (g && Srv.ticketState(code, g.ticket) === 'ok') {
      const s = {
        kind: 'guest',
        code,
        id: g.id
      };
      if (!Hub.inUse(identKey(s), 'r-' + code)) {
        setSession(s);
        sessRef.current = s;
        return routeSession(s);
      }
    }
    go('join', {
      code
    });
  };

  /* ── 부팅: 탭 신원 복원 → 마지막 연결로 바로 이어가기 ── */
  useEffect(() => {
    (async () => {
      await Hub.probe();
      if (Hub.clientClash()) {
        CLIENT = rid(12);
        sstore.set(KEYS.client, CLIENT);
        sstore.del(KEYS.session);
        Hub.set({});
      } // '탭 복제' 대응
      const code = parseJoin(location.hash);
      let sess = sstore.get(KEYS.session);
      const last0 = store.get(KEYS.last);
      const who = sess && sess.kind === 'acct' && sess.id || last0 && last0.kind === 'acct' && last0.id;
      if (who) {
        try {
          await Srv.start(who);
        } catch (e) {}
        // 서버에서 사라진 방을 가리키는 방 카드·방장 연결은 라우팅 전에 비움 (유령 방으로 들어가지 않게)
        if (reconcileMyRoom(who).length) say(HOST_CLOSED_MSG);
      }
      if (sess && !sessionValid(sess)) sess = null;
      if (code) return routeJoin(code, sess);
      if (sess) {
        setSession(sess);
        return routeSession(sess);
      }
      const last = store.get(KEYS.last);
      if (last && sessionValid(last)) {
        const lc0 = last.kind === 'acct' ? lastConnFor(last.id) : null;
        const w = last.kind === 'acct' ? lc0 ? channelOf(last.id, connFromLast(last.id, lc0)) : null : 'r-' + last.code;
        if (w && Hub.inUse(identKey(last), w)) {
          // 같은 계정이 다른 창에서 그 방에 들어가 있음 → 이 창은 계정 홈에서 다른 방을 고르게
          // (같은 방을 두 창에서 열면 자리·입장권이 서로 엉킴)
          if (last.kind === 'acct') {
            setSession(last);
            return go('home');
          }
          return go('gate', {
            reason: 'inuse',
            blocked: last
          });
        }
        setSession(last);
        return routeSession(last);
      }
      go('gate');
    })().catch(() => go('gate')).finally(() => setBoot(true));
    const onHash = () => {
      const c = parseJoin(location.hash);
      if (c && !(screenRef.current.name === 'main' && screenRef.current.conn.code === c)) routeJoin(c, sessRef.current);
    };
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  /* ── 탭 위치 알리기 (같은 브라우저 탭끼리의 표시용) ── */
  useEffect(() => {
    const me = session && session.id;
    Hub.set({
      where: screen.name === 'main' && me ? channelOf(me, screen.conn) : screen.name
    });
  }, [screen, session]);

  /* ── 다른 기기에서 맺은 친구도 이 기기 목록에 나타나게 ── */
  useEffect(() => {
    if (!session || session.kind !== 'acct' || !boot) return;
    const id = session.id;
    const contacts = Acct.get(id).contacts || {};
    const add = f => {
      if (f && f !== id && !contacts[f]) {
        contacts[f] = {
          addedAt: now(),
          via: 'sync'
        };
        added.push(f);
      }
    };
    const added = [];
    Object.keys(Srv.friendships()).forEach(k => {
      const parts = k.split('~');
      if (parts[0] === id) add(parts[1]);else if (parts[1] === id) add(parts[0]);
    });
    Srv.requests().forEach(q => {
      if (q.status === 'accepted' || q.status === 'pending') {
        if (q.from === id) add(q.to);else if (q.to === id) add(q.from);
      }
    });
    if (added.length) Acct.update(id, d => {
      d.contacts = contacts;
    });
  }, [tickV, session, boot]);

  /* ── 친구가 연결을 걸면 이 기기에서도 바로 그 친구 화면으로 ── */
  useEffect(() => {
    if (!session || session.kind !== 'acct' || !boot) return;
    const r = Srv.pendingRing();
    if (!r || !r.from || r.from === session.id) return;
    if (screen.name === 'main') return;
    if (now() - (r.at || 0) > 45000) return;
    if (ringSeen.current === r.at) return;
    ringSeen.current = r.at;
    say(`${r.from} 님이 연결을 걸었어요`);
    enterConn(session.id, {
      kind: 'friend',
      peer: r.from
    });
  }, [tickV, session, screen.name, boot]);

  /* ── 서버와 맞추기: 화면에 돌아올 때, 친구 목록에 있는 동안 가끔 ── */
  useEffect(() => {
    if (!session || session.kind !== 'acct') return;
    const ping = () => {
      if (!document.hidden) Srv.refresh();
    };
    document.addEventListener('visibilitychange', ping);
    window.addEventListener('focus', ping);
    return () => {
      document.removeEventListener('visibilitychange', ping);
      window.removeEventListener('focus', ping);
    };
  }, [session && session.id]);
  useEffect(() => {
    if (!session || session.kind !== 'acct') return;
    if (screen.name !== 'home' && screen.name !== 'settings' && screen.name !== 'gate') return;
    const id = setInterval(() => {
      if (!document.hidden) Srv.refresh();
    }, 12000);
    return () => clearInterval(id);
  }, [session && session.id, screen.name]);

  /* ── 방장 하트비트: 방 화면·홈·설정이 보이는 동안 15초마다 (숨겨져 있으면 안 보냄) ── */
  const beatCode = (() => {
    if (!session || session.kind !== 'acct') return null;
    if (screen.name === 'main') return screen.conn && screen.conn.kind === 'room' && screen.conn.role === 'host' ? screen.conn.code : null;
    if (screen.name === 'home' || screen.name === 'settings') return (Acct.get(session.id).room || {}).code || null;
    return null;
  })();
  useEffect(() => {
    if (!boot || !beatCode) return;
    const me = session.id;
    const tick = () => {
      if (!document.hidden) hostBeat(me, beatCode, false);
    };
    // 떠나는 순간(카톡 전환·앱 닫기)에만 한 번 남겨 10분 유예를 '나간 시각'부터 셉니다. 숨겨진 동안 반복은 없음
    const onVis = () => {
      if (document.hidden) hostBeat(me, beatCode, true, true);else tick();
    };
    tick(); // 진입·복귀 즉시 1회
    const id = setInterval(tick, 15000);
    document.addEventListener('visibilitychange', onVis);
    window.addEventListener('focus', tick);
    return () => {
      clearInterval(id);
      document.removeEventListener('visibilitychange', onVis);
      window.removeEventListener('focus', tick);
    };
  }, [boot, beatCode, session && session.id, screen.name]); // 화면이 바뀌면(방 화면 진입 등) 즉시 1회

  /* ── 서버에서 닫힌 방을 가리키는 방 카드는 비우고 방장에게 알림 (방 화면이면 Main이 퇴장하며 알림) ── */
  useEffect(() => {
    if (!session || session.kind !== 'acct' || !boot) return;
    const closed = reconcileMyRoom(session.id);
    if (!closed.length) return;
    const inRoom = screen.name === 'main' && screen.conn && screen.conn.kind === 'room' && screen.conn.role === 'host';
    if (!inRoom) say(HOST_CLOSED_MSG);
  }, [tickV, session, boot, screen.name]);

  /* ── 친구 요청: 내가 보낸 요청이 수락되면 바로 메인으로 / 받은 요청은 알림 ── */
  useEffect(() => {
    if (!session || session.kind !== 'acct' || !boot) return;
    const me = session.id;
    const reqs = Srv.requests();
    reqs.filter(q => q.to === me && q.status === 'pending' && !notified.current.has(q.id)).forEach(q => {
      notified.current.add(q.id);
      if (screen.name !== 'home') say(`${q.from} 님이 연결을 요청했어요 · 친구 목록에서 수락할 수 있어요`);
    });
    const acked = new Set(Acct.get(me).acked || []);
    const fresh = reqs.filter(q => q.from === me && q.status === 'accepted' && !acked.has(q.id) && now() - (q.answeredAt || 0) < 120000);
    if (!fresh.length) return;
    Acct.update(me, d => {
      d.acked = [...(d.acked || []), ...fresh.map(q => q.id)].slice(-200);
      fresh.forEach(q => {
        d.contacts[q.to] = d.contacts[q.to] || {
          addedAt: now()
        };
      });
    });
    const q = fresh[fresh.length - 1];
    if (!Srv.areFriends(me, q.to)) return;
    if (screen.name === 'home' || screen.name === 'settings') {
      say(`${q.to} 님이 수락했어요 · 이제 비밀번호 없이 바로 이어져요`);
      connectFriend(q.to);
    } else if (screen.name === 'main') {
      const c = screen.conn,
        r = c.kind === 'room' ? Srv.room(c.code) : null;
      const sameRoom = r && (c.role === 'guest' ? r.host === q.to : roomGuests(r).some(g => g.id === q.to));
      if (sameRoom) {
        say(`${q.to} 님이 수락했어요 · 친구 채널로 옮겨요`);
        enterConn(me, {
          kind: 'friend',
          peer: q.to
        });
      } else say(`${q.to} 님이 친구 요청을 수락했어요`);
    }
  }, [tickV, session, screen.name, boot]);

  /* ── 화면 핸들러 ── */
  const ringSeen = useRef(0);
  const connectFriend = peer => {
    const me2 = session && session.id;
    if (me2) Srv.ringFriend(peer);
    enterConn(me2, {
      kind: 'friend',
      peer
    });
  };
  const acceptRequest = async q => {
    const me = session.id;
    await Srv.respond(q.id, me, true);
    Acct.update(me, d => {
      d.contacts[q.from] = d.contacts[q.from] || {
        addedAt: now()
      };
    });
    say(`이제 ${q.from} 님과 친구예요`);
    enterConn(me, {
      kind: 'friend',
      peer: q.from
    });
  };
  const onJoined = ({
    id,
    code,
    ticket,
    seat,
    host,
    isAccount
  }) => {
    if (isAccount) {
      const s = {
        kind: 'acct',
        id
      };
      setSession(s);
      sessRef.current = s;
      Srv.start(id);
      Acct.update(id, d => {
        d.joined[code] = {
          ticket,
          seat,
          host,
          at: now()
        };
      });
      enterConn(id, {
        kind: 'room',
        code,
        role: 'guest',
        ticket,
        seat,
        host
      });
    } else {
      Guests.set(code, {
        id,
        ticket,
        seat,
        host,
        at: now()
      });
      const s = {
        kind: 'guest',
        code,
        id
      };
      setSession(s);
      sessRef.current = s;
      go('main', {
        conn: {
          kind: 'room',
          code,
          role: 'guest',
          ticket,
          seat,
          host
        }
      });
    }
  };
  const onExit = reason => {
    const s = sessRef.current,
      conn = screenRef.current.conn;
    if (reason === 'become-account') {
      const r = Srv.room(conn.code);
      return go('signup', {
        fromGuest: {
          code: conn.code,
          id: s.id,
          ticket: conn.ticket,
          host: r ? r.host : ''
        }
      });
    }
    // 다른 기기가 손님 자리를 이어받음: 이 기기의 입장권은 무효 → 안내 후 그 방의 입장 화면에서 대기 (비밀번호로 다시 이어받을 수 있음)
    if (reason === 'moved' && conn && conn.kind === 'room') {
      say(EXIT_MSG.moved);
      if (s && s.kind === 'acct') Acct.update(s.id, d => {
        d.lastConn = null;
        delete d.joined[conn.code];
      });else {
        Guests.set(conn.code, null);
        setSession(null);
      }
      return go('join', {
        code: conn.code
      });
    }
    const closedRoom = reason === 'room-gone' && conn && conn.kind === 'room';
    if (closedRoom) say(conn.role === 'host' ? HOST_CLOSED_MSG : GUEST_CLOSED_MSG);else if (EXIT_MSG[reason]) say(EXIT_MSG[reason]);
    if (s && s.kind === 'acct') {
      Acct.update(s.id, d => {
        d.lastConn = null;
        if (conn && conn.kind === 'room' && conn.role === 'guest' && reason !== 'home') delete d.joined[conn.code];
      });
      if ((closedRoom || reason === 'deleted') && conn.role === 'host') clearLocalRoom(s.id, conn.code); // 닫힌 방 카드·링크를 다시 공유하지 않게
      if (conn && conn.kind === 'room') clearHash();
      return go('home');
    }
    if (conn && conn.kind === 'room') Guests.set(conn.code, null);
    setSession(null);
    clearHash();
    go('gate');
  };
  const onSignedUp = (id, fromGuest) => {
    if (fromGuest) {
      const {
        code,
        ticket,
        host
      } = fromGuest;
      if (Srv.validTicket(code, ticket)) {
        Srv.renameGuest(code, ticket, id, true);
        Acct.update(id, d => {
          d.joined[code] = {
            ticket,
            host,
            at: now()
          };
        });
      }
      if (host) Acct.update(id, d => {
        d.contacts[host] = d.contacts[host] || {
          addedAt: now(),
          via: 'room'
        };
      });
      Guests.set(code, null);
      say(`${host} 님을 친구 목록에 저장했어요 · 연결 요청을 보내 보세요`);
    }
    const s = {
      kind: 'acct',
      id
    };
    setSession(s);
    sessRef.current = s;
    Srv.start(id);
    go('home');
  };
  const logout = () => {
    setSession(null);
    store.del(KEYS.last);
    go('gate');
  };
  if (!boot) return /*#__PURE__*/React.createElement("div", {
    className: "app"
  });
  const me = session && session.id;
  let view = null;
  switch (screen.name) {
    case 'gate':
      view = /*#__PURE__*/React.createElement(Gate, {
        reason: screen.reason,
        blocked: screen.blocked,
        onCreate: () => go('signup'),
        onJoin: () => go('join', {
          code: null
        }),
        onUse: useAccount
      });
      break;
    case 'signup':
      view = /*#__PURE__*/React.createElement(Signup, {
        key: screen.fromGuest ? 'g' : 'n',
        initialId: screen.fromGuest ? screen.fromGuest.id : '',
        fromGuest: screen.fromGuest,
        onDone: id => onSignedUp(id, screen.fromGuest),
        onCancel: screen.fromGuest ? () => go('main', {
          conn: {
            kind: 'room',
            code: screen.fromGuest.code,
            role: 'guest',
            ticket: screen.fromGuest.ticket
          }
        }) : session && session.kind === 'acct' ? () => go('home') : () => go('gate')
      });
      break;
    case 'join':
      view = /*#__PURE__*/React.createElement(Join, {
        key: screen.code || 'manual',
        initialCode: screen.code,
        session: session,
        onJoined: onJoined,
        onHostEnter: code => enterConn(me, {
          kind: 'room',
          code,
          role: 'host'
        }),
        onCancel: () => {
          clearHash();
          if (session && session.kind === 'acct') go('home');else go('gate');
        }
      });
      break;
    case 'home':
      view = /*#__PURE__*/React.createElement(Home, {
        me: me,
        onConnect: connectFriend,
        onAccept: acceptRequest,
        onSettings: focus => go('settings', {
          focus
        }),
        onEnterRoom: code => enterConn(me, {
          kind: 'room',
          code,
          role: 'host'
        }),
        onEnterJoined: code => {
          const j = Acct.get(me).joined[code];
          enterConn(me, {
            kind: 'room',
            code,
            role: 'guest',
            ticket: j.ticket,
            seat: j.seat
          });
        }
      });
      break;
    case 'settings':
      view = /*#__PURE__*/React.createElement(Settings, {
        me: me,
        focus: screen.focus,
        onBack: () => go('home'),
        onSwitch: () => go('gate', {
          reason: 'switch'
        }),
        onNewAccount: () => go('signup'),
        onLogout: logout,
        onEnterRoom: code => enterConn(me, {
          kind: 'room',
          code,
          role: 'host'
        })
      });
      break;
    case 'main':
      if (!session) {
        view = /*#__PURE__*/React.createElement("div", {
          className: "app"
        });
        break;
      }
      view = /*#__PURE__*/React.createElement(Main, {
        key: channelOf(me, screen.conn) + '|' + me,
        me: me,
        conn: screen.conn,
        isAccount: session.kind === 'acct',
        onExit: onExit,
        onSettings: () => go('settings'),
        onSwitchFriend: peer => {
          say(`이제 ${peer} 님과 친구예요 · 비밀번호 없이 이어져요`);
          connectFriend(peer);
        }
      });
      break;
    default:
      view = /*#__PURE__*/React.createElement("div", {
        className: "app"
      });
  }
  return /*#__PURE__*/React.createElement(React.Fragment, null, view, toast && /*#__PURE__*/React.createElement("div", {
    key: toast.id,
    className: "toast",
    role: "status",
    onAnimationEnd: () => setToast(t => t && t.id === toast.id ? null : t)
  }, toast.text));
}
ReactDOM.createRoot(document.getElementById('root')).render(/*#__PURE__*/React.createElement(App, null));
