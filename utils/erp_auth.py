import os
from typing import Optional

import jwt
from fastapi import Header, HTTPException, Query

JWT_SECRET = os.getenv("JWT_SECRET")
JWT_ALGO = "HS256"


def verify_erp_token(
    authorization: Optional[str] = Header(None),
    token: Optional[str] = Query(default=None),
):
    secret = JWT_SECRET or os.getenv("JWT_SECRET")
    if not secret or secret == "fallback_secret":
        raise HTTPException(status_code=500, detail="JWT_SECRET not configured")
    raw_token = None
    if authorization and authorization.startswith("Bearer "):
        raw_token = authorization.split(" ", 1)[1].strip()
    elif token:
        raw_token = token.strip()
    if not raw_token:
        raise HTTPException(status_code=401, detail="No token provided")
    token = raw_token
    try:
        decoded = jwt.decode(token, secret, algorithms=[JWT_ALGO])
    except jwt.ExpiredSignatureError:
        raise HTTPException(status_code=401, detail="Session expired")
    except Exception:
        raise HTTPException(status_code=401, detail="Invalid session")

    if (
        decoded.get("scope")
        or decoded.get("purpose")
        or (decoded.get("module") and decoded.get("module") != "own_equipment")
        or (not decoded.get("id") and not decoded.get("role"))
    ):
        raise HTTPException(
            status_code=403, detail="Access Denied: Invalid token scope."
        )
    return decoded


def make_erp_auth_dependency(allowed_roles: tuple[str, ...], allowed_modules: tuple[str, ...] = ()):
    def _verify(
        authorization: Optional[str] = Header(None),
        token: Optional[str] = Query(default=None),
    ):
        secret = JWT_SECRET or os.getenv("JWT_SECRET")
        if not secret or secret == "fallback_secret":
            raise HTTPException(status_code=500, detail="JWT_SECRET not configured")
        raw_token = None
        if authorization and authorization.startswith("Bearer "):
            raw_token = authorization.split(" ", 1)[1].strip()
        elif token:
            raw_token = token.strip()
        if not raw_token:
            raise HTTPException(status_code=401, detail="No token provided")
        try:
            decoded = jwt.decode(raw_token, secret, algorithms=[JWT_ALGO])
        except jwt.ExpiredSignatureError:
            raise HTTPException(status_code=401, detail="Session expired")
        except Exception:
            raise HTTPException(status_code=401, detail="Invalid session")

        module = decoded.get("module")
        if decoded.get("scope") or decoded.get("purpose") or (module and module not in allowed_modules):
            raise HTTPException(status_code=403, detail="Access Denied: Invalid token scope.")

        role = str(decoded.get("role") or "").strip().lower()
        if role not in {r.lower() for r in allowed_roles}:
            raise HTTPException(status_code=403, detail="Access Denied: Insufficient permissions.")
        return decoded

    return _verify