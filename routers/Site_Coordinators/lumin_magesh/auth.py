import os
import jwt
from datetime import datetime, timedelta
from typing import Optional
from fastapi import APIRouter, HTTPException, Header
from pydantic import BaseModel
from dotenv import load_dotenv

load_dotenv()

router = APIRouter(prefix="/lumin-magesh", tags=["Lumin Magesh Auth"])

JWT_SECRET = os.getenv("JWT_SECRET")
if not JWT_SECRET:
    raise RuntimeError("JWT_SECRET is not set in .env")
LUMIN_PASSCODE = os.getenv("LUMIN_MAGESH", "")

class LoginRequest(BaseModel):
    passcode: str

def verify_lumin_token(authorization: Optional[str] = Header(None)):
    if not authorization or not authorization.startswith("Bearer "):
        raise HTTPException(status_code=401, detail="Unauthorized: Missing Token")
    token = authorization.split(" ")[1]
    try:
        payload = jwt.decode(token, JWT_SECRET, algorithms=["HS256"])
        if payload.get("role") != "lumin_magesh":
            raise HTTPException(status_code=403, detail="Forbidden: Invalid Role")
        return payload
    except jwt.ExpiredSignatureError:
        raise HTTPException(status_code=401, detail="Session Expired. Please login again.")
    except jwt.InvalidTokenError:
        raise HTTPException(status_code=401, detail="Invalid Token")

@router.post("/login")
def login_lumin(req: LoginRequest):
    if not LUMIN_PASSCODE:
        raise HTTPException(status_code=500, detail="LUMIN_MAGESH passcode not configured in .env")
    if req.passcode.strip() != LUMIN_PASSCODE.strip():
        raise HTTPException(status_code=401, detail="Invalid Access Code")
    
    token = jwt.encode(
        {
            "module": "lumin_magesh",
            "role": "lumin_magesh",
            "exp": datetime.utcnow() + timedelta(hours=12)
        },
        JWT_SECRET,
        algorithm="HS256"
    )
    return {"status": "success", "token": token}