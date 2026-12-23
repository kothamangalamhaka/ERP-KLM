import asyncio
import base64
import hashlib
import hmac
import json
import os
import threading
import time
import uuid
from datetime import datetime, timedelta, timezone
from typing import Optional

import jwt
import psycopg2
from fastapi import APIRouter, Header, HTTPException, Query, Request, WebSocket, WebSocketDisconnect
from fastapi.responses import StreamingResponse
from psycopg2.extras import RealDictCursor
from psycopg2.pool import ThreadedConnectionPool
from pydantic import BaseModel

router = APIRouter(
    prefix="/py/clock-chat",
    tags=["Clock Chat"],
)

BASE_DIR = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
UPLOAD_DIR = os.path.join(BASE_DIR, "public", "uploads", "clock_chat")
MAX_MEDIA_BYTES = 3 * 1024 * 1024
ALLOWED_EXTS = {"webp", "jpg", "jpeg", "png", "webm", "ogg", "mp3", "m4a", "enc"}
PURGE_INTERVAL_SEC = 6 * 3600
_LAST_PURGE_TS = 0.0


_DB_POOL = None
_DB_POOL_LOCK = threading.Lock()


class _PooledConn:
    def __init__(self, pool_ref, conn):
        self._pool = pool_ref
        self._conn = conn

    def __getattr__(self, name):
        return getattr(self._conn, name)

    def close(self):
        if self._conn is not None:
            try:
                self._pool.putconn(self._conn, close=bool(self._conn.closed))
            except Exception:
                try:
                    self._conn.close()
                except Exception:
                    pass
            self._conn = None


def get_db():
    global _DB_POOL
    if _DB_POOL is None:
        with _DB_POOL_LOCK:
            if _DB_POOL is None:
                _DB_POOL = ThreadedConnectionPool(
                    minconn=1,
                    maxconn=15,
                    dbname=os.getenv("DB_NAME"),
                    user=os.getenv("DB_USER"),
                    password=os.getenv("DB_PASS"),
                    host=os.getenv("DB_HOST", "127.0.0.1"),
                    port=os.getenv("DB_PORT", "5432"),
                    connect_timeout=5,
                    cursor_factory=RealDictCursor,
                )
    return _PooledConn(_DB_POOL, _DB_POOL.getconn())


def get_jwt_secret() -> str:
    secret = os.getenv("CHAT_JWT_SECRET", "").strip()
    if not secret:
        raise HTTPException(status_code=500, detail="CHAT_JWT_SECRET not configured")
    return secret


def hash_code(code: str) -> str:
    salt = os.urandom(16)
    dk = hashlib.pbkdf2_hmac("sha256", code.encode("utf-8"), salt, 120000)
    return f"{salt.hex()}:{dk.hex()}"


def verify_code(code: str, stored: str) -> bool:
    try:
        salt_hex, dk_hex = stored.split(":", 1)
        salt = bytes.fromhex(salt_hex)
        expected = bytes.fromhex(dk_hex)
        actual = hashlib.pbkdf2_hmac("sha256", code.encode("utf-8"), salt, 120000)
        return hmac.compare_digest(actual, expected)
    except Exception:
        return False


def create_chat_token(user_id: int, username: str) -> str:
    payload = {
        "uid": user_id,
        "uname": username,
        "scope": "clock_chat",
        "exp": datetime.now(timezone.utc) + timedelta(days=7),
    }
    return jwt.encode(payload, get_jwt_secret(), algorithm="HS256")


def require_chat_user(authorization: Optional[str]) -> dict:
    if not authorization or not authorization.startswith("Bearer "):
        raise HTTPException(status_code=401, detail="Login required")
    token = authorization.split(" ", 1)[1].strip()
    try:
        data = jwt.decode(token, get_jwt_secret(), algorithms=["HS256"])
        if data.get("scope") != "clock_chat":
            raise HTTPException(status_code=401, detail="Invalid token scope")
        return {"id": int(data["uid"]), "username": str(data["uname"])}
    except jwt.ExpiredSignatureError:
        raise HTTPException(status_code=401, detail="Session expired, please login again")
    except Exception:
        raise HTTPException(status_code=401, detail="Invalid chat token")


def safe_unlink_media(media_path: Optional[str]):
    if not media_path or not media_path.startswith("/uploads/clock_chat/"):
        return
    fname = os.path.basename(media_path)
    target = os.path.realpath(os.path.join(UPLOAD_DIR, fname))
    root = os.path.realpath(UPLOAD_DIR)
    if target.startswith(root + os.sep) and os.path.isfile(target):
        try:
            os.remove(target)
        except OSError:
            pass


_SUB_LOCK = threading.Lock()
_SUBSCRIBERS = set()
_ONLINE_USERS = {}


def mark_user_online(uid: Optional[int]):
    if uid:
        with _SUB_LOCK:
            _ONLINE_USERS[int(uid)] = time.monotonic()


def is_user_online(uid: int) -> bool:
    with _SUB_LOCK:
        ts = _ONLINE_USERS.get(int(uid), 0.0)
    return (time.monotonic() - ts) < 45.0


def _safe_enqueue(q: asyncio.Queue, event_data: dict):
    if q.full():
        try:
            q.get_nowait()
        except asyncio.QueueEmpty:
            pass
    try:
        q.put_nowait(event_data)
    except asyncio.QueueFull:
        pass


def broadcast_chat_event(event_data: dict):
    with _SUB_LOCK:
        subs = list(_SUBSCRIBERS)
    for loop, q in subs:
        try:
            loop.call_soon_threadsafe(_safe_enqueue, q, event_data)
        except Exception:
            pass


@router.get("/stream")
async def stream_chat_events(request: Request, token: Optional[str] = Query(None), calls: int = Query(0)):
    uid = None
    if token:
        try:
            uid = require_chat_user(f"Bearer {token}")["id"]
        except HTTPException:
            uid = None

    loop = asyncio.get_running_loop()
    q: asyncio.Queue = asyncio.Queue(maxsize=50)
    entry = (loop, q)
    with _SUB_LOCK:
        _SUBSCRIBERS.add(entry)

    async def event_gen():
        last_keepalive = time.monotonic()
        mark_user_online(uid)
        try:
            yield ": connected\n\n"
            while not await request.is_disconnected():
                mark_user_online(uid)
                try:
                    ev = await asyncio.wait_for(q.get(), timeout=5.0)
                    if ev.get("type") == "call_signal" and calls != 1:
                        continue
                    if ev.get("type") in {"private", "call_signal"}:
                        if uid is None or (ev.get("recipient_id") != uid and ev.get("sender_id") != uid):
                            continue
                    yield f"data: {json.dumps(ev)}\n\n"
                    last_keepalive = time.monotonic()
                except asyncio.TimeoutError:
                    if time.monotonic() - last_keepalive >= 20.0:
                        yield ": keepalive\n\n"
                        last_keepalive = time.monotonic()
        finally:
            with _SUB_LOCK:
                _SUBSCRIBERS.discard(entry)

    return StreamingResponse(
        event_gen(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


def purge_expired_if_due():
    global _LAST_PURGE_TS
    now = time.time()
    if now - _LAST_PURGE_TS < PURGE_INTERVAL_SEC:
        return
    _LAST_PURGE_TS = now
    conn = get_db()
    try:
        with conn.cursor() as cur:
            cur.execute(
                "DELETE FROM clock_chat_messages WHERE expires_at <= NOW() RETURNING media_path"
            )
            expired = cur.fetchall()
        conn.commit()
        for row in expired:
            safe_unlink_media(row.get("media_path"))
    except Exception:
        conn.rollback()
    finally:
        conn.close()


class SignupReq(BaseModel):
    username: str
    code: str
    public_key_jwk: str
    enc_private_key: str


class LoginReq(BaseModel):
    username: str
    code: str


class SendMsgReq(BaseModel):
    chat_type: str
    recipient_id: Optional[int] = None
    reply_to_id: Optional[int] = None
    reply_preview: Optional[str] = None
    body_text: Optional[str] = None
    cipher_sender: Optional[str] = None
    cipher_recipient: Optional[str] = None
    media_type: Optional[str] = None
    media_base64: Optional[str] = None
    media_ext: Optional[str] = None
    media_enc_meta: Optional[str] = None


@router.post("/auth/signup")
def chat_signup(req: SignupReq):
    uname = req.username.strip()
    code = req.code.strip()
    if len(uname) < 2 or len(uname) > 40:
        raise HTTPException(status_code=400, detail="Name must be 2-40 characters")
    if len(code) < 4 or len(code) > 64:
        raise HTTPException(status_code=400, detail="Security code must be at least 4 characters")

    conn = get_db()
    try:
        with conn.cursor() as cur:
            cur.execute("SELECT id FROM clock_chat_users WHERE LOWER(username) = LOWER(%s)", (uname,))
            if cur.fetchone():
                raise HTTPException(status_code=409, detail="Username already registered. Please Login.")
            cur.execute(
                """
                INSERT INTO clock_chat_users (username, code_hash, public_key_jwk, enc_private_key)
                VALUES (%s, %s, %s, %s)
                RETURNING id, username, public_key_jwk, enc_private_key
                """,
                (uname, hash_code(code), req.public_key_jwk, req.enc_private_key),
            )
            user = cur.fetchone()
        conn.commit()
        token = create_chat_token(user["id"], user["username"])
        return {
            "token": token,
            "user": {
                "id": user["id"],
                "username": user["username"],
                "public_key_jwk": user["public_key_jwk"],
                "enc_private_key": user["enc_private_key"],
            },
        }
    except HTTPException:
        conn.rollback()
        raise
    except Exception as e:
        conn.rollback()
        raise HTTPException(status_code=500, detail=str(e))
    finally:
        conn.close()


@router.post("/auth/login")
def chat_login(req: LoginReq):
    uname = req.username.strip()
    code = req.code.strip()
    conn = get_db()
    try:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT id, username, code_hash, public_key_jwk, enc_private_key
                FROM clock_chat_users
                WHERE LOWER(username) = LOWER(%s)
                """,
                (uname,),
            )
            user = cur.fetchone()
        if not user or not verify_code(code, user["code_hash"]):
            raise HTTPException(status_code=401, detail="Invalid name or security code")
        token = create_chat_token(user["id"], user["username"])
        return {
            "token": token,
            "user": {
                "id": user["id"],
                "username": user["username"],
                "public_key_jwk": user["public_key_jwk"],
                "enc_private_key": user["enc_private_key"],
            },
        }
    finally:
        conn.close()


@router.post("/auth/refresh")
def refresh_chat_token(authorization: Optional[str] = Header(None)):
    me = require_chat_user(authorization)
    return {"token": create_chat_token(me["id"], me["username"])}


@router.get("/users")
def list_chat_users():
    conn = get_db()
    try:
        with conn.cursor() as cur:
            cur.execute(
                "SELECT id, username, public_key_jwk FROM clock_chat_users ORDER BY LOWER(username) ASC"
            )
            return {"users": cur.fetchall()}
    finally:
        conn.close()


@router.get("/group")
def get_group_messages():
    purge_expired_if_due()
    conn = get_db()
    try:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT id, sender_id, sender_name, reply_to_id, reply_preview,
                       body_text, media_type, media_path, created_at
                FROM clock_chat_messages
                WHERE chat_type = 'group' AND expires_at > NOW()
                ORDER BY id DESC
                LIMIT 80
                """
            )
            rows = cur.fetchall()
        rows.reverse()
        return {"messages": rows}
    finally:
        conn.close()


@router.get("/private-threads")
def get_private_threads(authorization: Optional[str] = Header(None)):
    me = require_chat_user(authorization)
    purge_expired_if_due()
    conn = get_db()
    try:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT u.id, u.username, u.public_key_jwk,
                       MAX(m.created_at) AS last_at,
                       COALESCE(MAX(m.id), 0) AS last_msg_id,
                       COALESCE(MAX(CASE WHEN m.sender_id = u.id THEN m.id END), 0) AS last_incoming_id,
                       COUNT(m.id) AS msg_count
                FROM clock_chat_users u
                LEFT JOIN clock_chat_messages m
                  ON m.chat_type = 'private'
                 AND m.expires_at > NOW()
                 AND ((m.sender_id = %s AND m.recipient_id = u.id)
                   OR (m.sender_id = u.id AND m.recipient_id = %s))
                WHERE u.id <> %s
                GROUP BY u.id, u.username, u.public_key_jwk
                ORDER BY MAX(m.created_at) DESC NULLS LAST, LOWER(u.username) ASC
                """,
                (me["id"], me["id"], me["id"]),
            )
            rows = cur.fetchall()
            for r in rows:
                r["online"] = is_user_online(r["id"])
            return {"threads": rows}
    finally:
        conn.close()


@router.get("/private/{peer_id}")
def get_private_messages(peer_id: int, authorization: Optional[str] = Header(None)):
    me = require_chat_user(authorization)
    conn = get_db()
    try:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT id, sender_id, sender_name, recipient_id, recipient_name,
                       reply_to_id, reply_preview, cipher_sender, cipher_recipient,
                       media_type, media_path, media_enc_meta, created_at
                FROM clock_chat_messages
                WHERE chat_type = 'private'
                  AND expires_at > NOW()
                  AND ((sender_id = %s AND recipient_id = %s)
                    OR (sender_id = %s AND recipient_id = %s))
                ORDER BY id DESC
                LIMIT 100
                """,
                (me["id"], peer_id, peer_id, me["id"]),
            )
            rows = cur.fetchall()
        rows.reverse()
        return {"messages": rows}
    finally:
        conn.close()


@router.post("/send")
def send_chat_message(req: SendMsgReq, authorization: Optional[str] = Header(None)):
    me = require_chat_user(authorization)
    ctype = req.chat_type.strip().lower()
    if ctype not in {"group", "private"}:
        raise HTTPException(status_code=400, detail="Invalid chat_type")

    if ctype == "group" and not (req.body_text and req.body_text.strip()) and not req.media_base64:
        raise HTTPException(status_code=400, detail="Empty message")
    if ctype == "private":
        if not req.recipient_id:
            raise HTTPException(status_code=400, detail="Recipient required for private chat")
        if not req.cipher_sender or not req.cipher_recipient:
            raise HTTPException(status_code=400, detail="Encrypted payload required")

    media_path = None
    media_type = None
    if req.media_base64:
        mtype = (req.media_type or "").strip().lower()
        if mtype not in {"image", "audio"}:
            raise HTTPException(status_code=400, detail="Invalid media type")
        ext = (req.media_ext or "bin").strip().lower().lstrip(".")
        if ext not in ALLOWED_EXTS:
            raise HTTPException(status_code=400, detail="Unsupported file extension")
        b64 = req.media_base64.split(",", 1)[-1]
        try:
            raw = base64.b64decode(b64, validate=True)
        except Exception:
            raise HTTPException(status_code=400, detail="Invalid media encoding")
        if len(raw) > MAX_MEDIA_BYTES:
            raise HTTPException(status_code=413, detail="Media exceeds 3MB limit")
        os.makedirs(UPLOAD_DIR, exist_ok=True)
        fname = f"{uuid.uuid4().hex}.{ext}"
        with open(os.path.join(UPLOAD_DIR, fname), "wb") as f:
            f.write(raw)
        media_path = f"/uploads/clock_chat/{fname}"
        media_type = mtype

    conn = get_db()
    try:
        recipient_name = None
        if ctype == "private":
            with conn.cursor() as cur:
                cur.execute("SELECT username FROM clock_chat_users WHERE id = %s", (req.recipient_id,))
                rec = cur.fetchone()
                if not rec:
                    raise HTTPException(status_code=404, detail="Recipient not found")
                recipient_name = rec["username"]

        with conn.cursor() as cur:
            cur.execute(
                """
                INSERT INTO clock_chat_messages
                  (chat_type, sender_id, sender_name, recipient_id, recipient_name,
                   reply_to_id, reply_preview, body_text, cipher_sender, cipher_recipient,
                   media_type, media_path, media_enc_meta)
                VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
                RETURNING id, chat_type, sender_id, sender_name, recipient_id, recipient_name,
                          reply_to_id, reply_preview, body_text, cipher_sender, cipher_recipient,
                          media_type, media_path, media_enc_meta, created_at
                """,
                (
                    ctype,
                    me["id"],
                    me["username"],
                    req.recipient_id if ctype == "private" else None,
                    recipient_name,
                    req.reply_to_id,
                    (req.reply_preview or "")[:120] if req.reply_preview else None,
                    req.body_text.strip() if (ctype == "group" and req.body_text) else None,
                    req.cipher_sender if ctype == "private" else None,
                    req.cipher_recipient if ctype == "private" else None,
                    media_type,
                    media_path,
                    req.media_enc_meta if ctype == "private" else None,
                ),
            )
            msg = cur.fetchone()
        conn.commit()
        broadcast_chat_event(
            {
                "type": ctype,
                "id": msg["id"],
                "sender_id": me["id"],
                "sender_name": me["username"],
                "recipient_id": msg["recipient_id"],
            }
        )
        return {"message": msg}
    except HTTPException:
        conn.rollback()
        safe_unlink_media(media_path)
        raise
    except Exception as e:
        conn.rollback()
        safe_unlink_media(media_path)
        raise HTTPException(status_code=500, detail=str(e))
    finally:
        conn.close()


@router.delete("/message/{msg_id}")
def delete_chat_message(msg_id: int, authorization: Optional[str] = Header(None)):
    me = require_chat_user(authorization)
    conn = get_db()
    try:
        with conn.cursor() as cur:
            cur.execute(
                "DELETE FROM clock_chat_messages WHERE id = %s AND sender_id = %s RETURNING media_path",
                (msg_id, me["id"]),
            )
            row = cur.fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Message not found or unauthorized")
        conn.commit()
        safe_unlink_media(row.get("media_path"))
        return {"ok": True}
    except HTTPException:
        conn.rollback()
        raise
    except Exception as e:
        conn.rollback()
        raise HTTPException(status_code=500, detail=str(e))
    finally:
        conn.close()


@router.delete("/private/{peer_id}/clear")
def clear_private_chat(peer_id: int, authorization: Optional[str] = Header(None)):
    me = require_chat_user(authorization)
    conn = get_db()
    try:
        with conn.cursor() as cur:
            cur.execute(
                """
                DELETE FROM clock_chat_messages
                WHERE chat_type = 'private'
                  AND ((sender_id = %s AND recipient_id = %s)
                    OR (sender_id = %s AND recipient_id = %s))
                RETURNING media_path
                """,
                (me["id"], peer_id, peer_id, me["id"]),
            )
            deleted_rows = cur.fetchall()
        conn.commit()
        for row in deleted_rows:
            safe_unlink_media(row.get("media_path"))
        return {"ok": True, "deleted": len(deleted_rows)}
    except Exception as e:
        conn.rollback()
        raise HTTPException(status_code=500, detail=str(e))
    finally:
        conn.close()


class CallSignalReq(BaseModel):
    target_id: int
    signal_type: str
    payload: Optional[dict] = None


@router.post("/ping")
def ping_online_status(authorization: Optional[str] = Header(None)):
    me = require_chat_user(authorization)
    mark_user_online(me["id"])
    return {"ok": True}


@router.post("/call-signal")
def send_call_signal(req: CallSignalReq, authorization: Optional[str] = Header(None)):
    me = require_chat_user(authorization)
    mark_user_online(me["id"])
    stype = req.signal_type.strip().lower()
    if stype not in {"offer", "answer", "ice", "decline", "hangup", "busy"}:
        raise HTTPException(status_code=400, detail="Invalid signal_type")
    broadcast_chat_event(
        {
            "type": "call_signal",
            "sender_id": me["id"],
            "sender_name": me["username"],
            "recipient_id": req.target_id,
            "signal_type": stype,
            "payload": req.payload or {},
        }
    )
    return {"ok": True}


_AUDIO_WS_PEERS = {}


@router.websocket("/ws-audio")
async def ws_audio_relay(
    websocket: WebSocket,
    token: Optional[str] = Query(None),
    peer_id: Optional[int] = Query(None),
):
    if not token or not peer_id:
        await websocket.close(code=1008)
        return
    try:
        me = require_chat_user(f"Bearer {token}")
        uid = int(me["id"])
        pid = int(peer_id)
    except Exception:
        await websocket.close(code=1008)
        return

    await websocket.accept()
    _AUDIO_WS_PEERS[uid] = (pid, websocket)
    try:
        while True:
            chunk = await websocket.receive_bytes()
            peer_entry = _AUDIO_WS_PEERS.get(pid)
            if peer_entry and peer_entry[0] == uid:
                try:
                    await peer_entry[1].send_bytes(chunk)
                except Exception:
                    pass
    except WebSocketDisconnect:
        pass
    except Exception:
        pass
    finally:
        cur = _AUDIO_WS_PEERS.get(uid)
        if cur and cur[1] is websocket:
            _AUDIO_WS_PEERS.pop(uid, None)