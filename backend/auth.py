import hashlib
import hmac
import os
import re
import secrets
import sqlite3
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone

from fastapi import Header, HTTPException
from config import DATA_DIR

DB_PATH = str(DATA_DIR / "users.sqlite3")


@contextmanager
def connect():
    os.makedirs(os.path.dirname(DB_PATH), exist_ok=True)
    db = sqlite3.connect(DB_PATH)
    db.row_factory = sqlite3.Row
    db.execute("PRAGMA foreign_keys = ON")
    try:
        yield db
        db.commit()
    finally:
        db.close()


def init_db():
    with connect() as db:
        db.execute("CREATE TABLE IF NOT EXISTS users (id INTEGER PRIMARY KEY, username TEXT UNIQUE NOT NULL, salt BLOB NOT NULL, password_hash BLOB NOT NULL)")
        columns = {row["name"] for row in db.execute("PRAGMA table_info(users)")}
        if "recovery_hash" not in columns:
            db.execute("ALTER TABLE users ADD COLUMN recovery_hash TEXT")
        db.execute("CREATE TABLE IF NOT EXISTS sessions (token_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, expires_at TEXT NOT NULL)")
        db.execute("CREATE TABLE IF NOT EXISTS auth_attempts (username TEXT NOT NULL, action TEXT NOT NULL, failed_at TEXT NOT NULL)")
        db.execute("CREATE INDEX IF NOT EXISTS auth_attempts_lookup ON auth_attempts(username, action, failed_at)")


def check_attempts(username, action):
    cutoff = (datetime.now(timezone.utc) - timedelta(minutes=15)).isoformat()
    with connect() as db:
        db.execute("DELETE FROM auth_attempts WHERE failed_at < ?", (cutoff,))
        count = db.execute("SELECT COUNT(*) FROM auth_attempts WHERE username = ? AND action = ?", (username, action)).fetchone()[0]
    if count >= 5:
        raise HTTPException(429, "Too many attempts. Try again in 15 minutes.")


def record_failure(username, action):
    with connect() as db:
        db.execute("INSERT INTO auth_attempts VALUES (?, ?, ?)", (username, action, datetime.now(timezone.utc).isoformat()))


def clear_attempts(username, action):
    with connect() as db:
        db.execute("DELETE FROM auth_attempts WHERE username = ? AND action = ?", (username, action))


def password_hash(password, salt):
    return hashlib.scrypt(password.encode(), salt=salt, n=16384, r=8, p=1)


def validate_password(password):
    if len(password) < 8:
        raise HTTPException(400, "Password must be at least 8 characters.")
    if "_" in password:
        raise HTTPException(400, "Password cannot contain underscores.")


def make_recovery_code():
    return "-".join(secrets.token_hex(4).upper() for _ in range(4))


def recovery_hash(code):
    return hashlib.sha256(code.replace("-", "").strip().upper().encode()).hexdigest()


def register(username, password):
    username = username.strip().lower()
    if len(username) > 254 or not re.fullmatch(r"[a-z0-9][a-z0-9.+-]*@[a-z0-9-]+(?:\.[a-z0-9-]+)+", username):
        raise HTTPException(400, "Enter a valid email address without underscores.")
    validate_password(password)
    salt = os.urandom(16)
    code = make_recovery_code()
    try:
        with connect() as db:
            cursor = db.execute("INSERT INTO users (username, salt, password_hash, recovery_hash) VALUES (?, ?, ?, ?)", (username, salt, password_hash(password, salt), recovery_hash(code)))
            user_id = cursor.lastrowid
    except sqlite3.IntegrityError:
        raise HTTPException(409, "Username already exists.") from None
    return {**create_session(user_id, username), "recovery_code": code}


def rotate_recovery_code(user_id):
    code = make_recovery_code()
    with connect() as db:
        db.execute("UPDATE users SET recovery_hash = ? WHERE id = ?", (recovery_hash(code), user_id))
    return {"recovery_code": code}


def reset_password(username, code, new_password):
    validate_password(new_password)
    username = username.strip().lower()
    check_attempts(username, "reset")
    with connect() as db:
        user = db.execute("SELECT id, recovery_hash FROM users WHERE username = ?", (username,)).fetchone()
        submitted_hash = recovery_hash(code)
        if not user or not user["recovery_hash"] or not hmac.compare_digest(user["recovery_hash"], submitted_hash):
            record_failure(username, "reset")
            raise HTTPException(400, "Invalid account or recovery code.")
        new_code = make_recovery_code()
        salt = os.urandom(16)
        db.execute("UPDATE users SET salt = ?, password_hash = ?, recovery_hash = ? WHERE id = ? AND recovery_hash = ?", (salt, password_hash(new_password, salt), recovery_hash(new_code), user["id"], submitted_hash))
        if db.total_changes != 1:
            raise HTTPException(400, "Recovery code has already been used.")
        db.execute("DELETE FROM sessions WHERE user_id = ?", (user["id"],))
    clear_attempts(username, "reset")
    return {"recovery_code": new_code}


def login(username, password):
    username = username.strip().lower()
    check_attempts(username, "login")
    with connect() as db:
        user = db.execute("SELECT * FROM users WHERE username = ?", (username,)).fetchone()
    if not user or not hmac.compare_digest(user["password_hash"], password_hash(password, user["salt"])):
        record_failure(username, "login")
        raise HTTPException(401, "Invalid username or password.")
    clear_attempts(username, "login")
    return create_session(user["id"], user["username"])


def create_session(user_id, username):
    token = secrets.token_urlsafe(32)
    expires = (datetime.now(timezone.utc) + timedelta(days=7)).isoformat()
    with connect() as db:
        db.execute("INSERT INTO sessions VALUES (?, ?, ?)", (hashlib.sha256(token.encode()).hexdigest(), user_id, expires))
    return {"token": token, "user": {"id": user_id, "username": username}}


def current_user(authorization: str | None = Header(default=None)):
    if not authorization or not authorization.startswith("Bearer "):
        raise HTTPException(401, "Please sign in.")
    token_hash = hashlib.sha256(authorization[7:].encode()).hexdigest()
    with connect() as db:
        row = db.execute("SELECT users.id, users.username, sessions.expires_at FROM sessions JOIN users ON users.id = sessions.user_id WHERE sessions.token_hash = ?", (token_hash,)).fetchone()
    if not row or datetime.fromisoformat(row["expires_at"]) <= datetime.now(timezone.utc):
        raise HTTPException(401, "Session expired. Please sign in again.")
    return {"id": row["id"], "username": row["username"]}


def logout(authorization: str | None = Header(default=None)):
    if authorization and authorization.startswith("Bearer "):
        with connect() as db:
            db.execute("DELETE FROM sessions WHERE token_hash = ?", (hashlib.sha256(authorization[7:].encode()).hexdigest(),))
