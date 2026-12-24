import os
from typing import Optional

import jwt
from fastapi import Header, HTTPException

JWT_SECRET = os.getenv("JWT_SECRET")
JWT_ALGO = "HS256"


def verify_erp_token(authorization: Optional[str] = Header(None)):
    secret = JWT_SECRET or os.getenv("JWT_SECRET")
    if not secret or secret == "fallback_secret":
        raise HTTPException(status_code=500, detail="JWT_SECRET not configured")
    if not authorization or not authorization.startswith("Bearer "):
        raise HTTPException(status_code=401, detail="No token provided")
    token = authorization.split(" ", 1)[1].strip()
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