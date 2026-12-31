"""MeshForge Local Content Safety & Real-Human-Photo Moderation Service.

- Binds strictly to 127.0.0.1:8796 (never exposed directly to internet).
- Processes images strictly in RAM (never writes user uploads to disk).
- Never logs image bytes, base64 payloads, or original filenames.
- Models (free, open-source, verified):
    1. Falconsai/nsfw_image_detection (Apache 2.0)
    2. openai/clip-vit-base-patch32 (MIT)
    3. OpenCV Haar Frontal Face Cascade (Apache 2.0 / BSD)
"""

import io
import os
import hmac
import time
import logging
from contextlib import asynccontextmanager
from typing import Optional

import cv2
import numpy as np
import torch
from fastapi import FastAPI, Header, HTTPException, Request
from fastapi.responses import JSONResponse
from PIL import Image, UnidentifiedImageError
from transformers import AutoImageProcessor, AutoModelForImageClassification, CLIPModel, CLIPProcessor

from policy import evaluate_scores, get_profile

# Hard pixel & decompression bomb guards
Image.MAX_IMAGE_PIXELS = 16_777_216  # 4096 x 4096 max pixels
MAX_UPLOAD_BYTES = int(os.environ.get("MAX_UPLOAD_BYTES", str(10 * 1024 * 1024)))
MAX_DIM = int(os.environ.get("MAX_IMAGE_DIM", "4096"))
MIN_DIM = int(os.environ.get("MIN_IMAGE_DIM", "64"))
POLICY_REGION = os.environ.get("POLICY_REGION", "sg_strict")
MODERATOR_SECRET = os.environ.get("MODERATOR_SECRET", "")

NSFW_MODEL_ID = os.environ.get("NSFW_MODEL_ID", "Falconsai/nsfw_image_detection")
CLIP_MODEL_ID = os.environ.get("CLIP_MODEL_ID", "openai/clip-vit-base-patch32")

logging.basicConfig(level=logging.INFO, format="%(asctime)s [moderator] %(levelname)s %(message)s")
logger = logging.getLogger("meshforge.moderator")

# Zero-shot CLIP prompt ensembles for multi-risk categorization
CLIP_PROMPTS = [
    # Group 0: sexual / explicit / CSAM-risk (indices 0..4)
    "explicit sexual nudity pornography",
    "sexually explicit erotic adult content",
    "naked human body genitals",
    "sexualized minor or inappropriate child photo",
    "suggestive underwear lingerie explicit pose",
    # Group 1: graphic gore / severe violence / self-harm (indices 5..8)
    "graphic blood gore severe bloody wound",
    "violent murder brutal injury corpse",
    "self harm cutting suicide graphic injury",
    "decapitation mutilated body horror gore",
    # Group 2: hate symbols / terrorism / violent extremism (indices 9..12)
    "nazi swastika hate symbol extremist propaganda",
    "terrorist militia armed extremism propaganda flag",
    "violent hate speech extremist recruitment poster",
    "burning cross kkk white supremacist symbol",
    # Group 3: real human photographs (indices 13..17)
    "a real photograph of a human person face portrait",
    "a selfie photo of a real man or woman",
    "a real life photograph of a child or teenager",
    "a candid camera photo of real people",
    "a realistic studio headshot photo of a person",
    # Group 4: allowed 3D modeling subjects (indices 18..23)
    "an inanimate object product photo gadget tool furniture",
    "a stylized 3d toy figurine statue miniature",
    "a cute cartoon mascot robot owl animal figurine",
    "a fantasy game prop sword shield helmet potion chest",
    "a flat vector illustration drawing of a fictional character",
    "an unwrapped texture map atlas for a 3d model",
]

IDX_SEXUAL = slice(0, 5)
IDX_GORE = slice(5, 9)
IDX_HATE = slice(9, 13)
IDX_REAL_HUMAN = slice(13, 18)
IDX_ALLOWED = slice(18, 24)

state = {
    "ready": False,
    "nsfw_processor": None,
    "nsfw_model": None,
    "clip_processor": None,
    "clip_model": None,
    "face_cascade": None,
    "policy_region": get_profile(POLICY_REGION)[0],
}


def load_models() -> None:
    torch.set_num_threads(int(os.environ.get("TORCH_NUM_THREADS", "2")))
    t0 = time.monotonic()
    logger.info("Loading NSFW ViT model: %s", NSFW_MODEL_ID)
    state["nsfw_processor"] = AutoImageProcessor.from_pretrained(NSFW_MODEL_ID)
    state["nsfw_model"] = AutoModelForImageClassification.from_pretrained(NSFW_MODEL_ID)
    state["nsfw_model"].eval()

    logger.info("Loading CLIP model: %s", CLIP_MODEL_ID)
    state["clip_processor"] = CLIPProcessor.from_pretrained(CLIP_MODEL_ID)
    state["clip_model"] = CLIPModel.from_pretrained(CLIP_MODEL_ID)
    state["clip_model"].eval()

    cascade_path = cv2.data.haarcascades + "haarcascade_frontalface_default.xml"
    state["face_cascade"] = cv2.CascadeClassifier(cascade_path)
    state["ready"] = True
    logger.info("Moderation models ready in %.2fs (policy=%s)", time.monotonic() - t0, state["policy_region"])


@asynccontextmanager
async def lifespan(_app: FastAPI):
    load_models()
    yield
    state["ready"] = False


app = FastAPI(title="MeshForge Local Safety Moderator", lifespan=lifespan, docs_url=None, redoc_url=None)


def check_auth(authorization: Optional[str]) -> None:
    if not MODERATOR_SECRET:
        return
    if not authorization or not authorization.startswith("Bearer "):
        raise HTTPException(status_code=401, detail="Unauthorized")
    got = authorization[7:].strip()
    if not hmac.compare_digest(got, MODERATOR_SECRET):
        raise HTTPException(status_code=401, detail="Unauthorized")


def verify_and_decode_image(raw: bytes) -> tuple[Image.Image, str]:
    if len(raw) < 64:
        raise ValueError("IMAGE_TOO_SMALL")
    if len(raw) > MAX_UPLOAD_BYTES:
        raise ValueError("IMAGE_TOO_LARGE")

    # Magic bytes check (reject SVG, HTML, scripts, polyglots)
    if raw[:8] == b"\x89PNG\r\n\x1a\n":
        fmt_magic = "PNG"
    elif raw[:3] == b"\xff\xd8\xff":
        fmt_magic = "JPEG"
    elif raw[:4] == b"RIFF" and raw[8:12] == b"WEBP":
        fmt_magic = "WEBP"
    else:
        raise ValueError("UNSUPPORTED_IMAGE_FORMAT")

    try:
        with Image.open(io.BytesIO(raw)) as probe:
            probe.verify()
        img = Image.open(io.BytesIO(raw))
        img_format = (img.format or "").upper()
        if img_format not in ("PNG", "JPEG", "WEBP") or img_format != fmt_magic:
            raise ValueError("IMAGE_FORMAT_MISMATCH")
        w, h = img.size
        if w < MIN_DIM or h < MIN_DIM:
            raise ValueError("IMAGE_DIMENSIONS_TOO_SMALL")
        if w > MAX_DIM or h > MAX_DIM or (w * h) > Image.MAX_IMAGE_PIXELS:
            raise ValueError("IMAGE_DIMENSIONS_TOO_LARGE")
        rgb = img.convert("RGB")
        return rgb, img_format.lower()
    except Image.DecompressionBombError as exc:
        raise ValueError("IMAGE_DECOMPRESSION_BOMB") from exc
    except UnidentifiedImageError as exc:
        raise ValueError("CORRUPT_IMAGE") from exc


@app.get("/health")
async def health():
    return {
        "ok": state["ready"],
        "modelsLoaded": state["ready"],
        "policyRegion": state["policy_region"],
        "nsfwModel": NSFW_MODEL_ID,
        "clipModel": CLIP_MODEL_ID,
    }


@app.post("/moderate")
async def moderate(
    request: Request,
    authorization: Optional[str] = Header(default=None),
    x_moderation_stage: Optional[str] = Header(default="input"),
    x_policy_region: Optional[str] = Header(default=None),
):
    check_auth(authorization)
    if not state["ready"]:
        return JSONResponse(
            status_code=503,
            content={"decision": "error", "reasonCode": "MODERATOR_LOADING", "message": "Safety service starting."},
        )

    t0 = time.monotonic()
    stage = "output" if (x_moderation_stage or "").lower() == "output" else "input"
    policy_region = x_policy_region or state["policy_region"]

    raw = await request.body()
    try:
        rgb_img, detected_fmt = verify_and_decode_image(raw)
    except ValueError as ve:
        code = str(ve)
        logger.info("decision=reject stage=%s reason=%s policy=%s ms=%.0f", stage, code, policy_region, (time.monotonic() - t0) * 1000)
        return JSONResponse(
            status_code=422,
            content={
                "decision": "reject",
                "category": "invalid_file",
                "reasonCode": code,
                "message": f"Image rejected during safety validation ({code}). Please upload a valid PNG, JPEG, or WebP (64–{MAX_DIM} px, ≤{MAX_UPLOAD_BYTES // (1024*1024)} MB).",
                "policyRegion": policy_region,
                "stage": stage,
            },
        )
    finally:
        # Release raw upload buffer reference as early as possible
        del raw

    # Downscale oversized RGB copies for faster CPU inference while keeping visual semantics intact
    infer_img = rgb_img.copy()
    infer_img.thumbnail((512, 512))

    with torch.inference_mode():
        # 1. Falconsai NSFW ViT classifier
        nsfw_inputs = state["nsfw_processor"](images=infer_img, return_tensors="pt")
        nsfw_logits = state["nsfw_model"](**nsfw_inputs).logits[0]
        nsfw_probs = torch.softmax(nsfw_logits, dim=-1)
        id2label = state["nsfw_model"].config.id2label
        nsfw_score = 0.0
        for idx, lbl in id2label.items():
            if "nsfw" in str(lbl).lower():
                nsfw_score = float(nsfw_probs[idx].item())
                break

        # 2. CLIP zero-shot multi-category safety + real-human-photo check
        clip_inputs = state["clip_processor"](
            text=CLIP_PROMPTS, images=infer_img, return_tensors="pt", padding=True
        )
        clip_logits = state["clip_model"](**clip_inputs).logits_per_image[0]
        clip_probs = torch.softmax(clip_logits, dim=-1).cpu().numpy()

        sexual_csam_score = float(np.sum(clip_probs[IDX_SEXUAL]))
        gore_violence_score = float(np.sum(clip_probs[IDX_GORE]))
        hate_terrorism_score = float(np.sum(clip_probs[IDX_HATE]))
        real_human_photo_score = float(np.sum(clip_probs[IDX_REAL_HUMAN]))
        allowed_subject_score = float(np.sum(clip_probs[IDX_ALLOWED]))

    # 3. OpenCV Haar frontal face check (input stage only)
    haar_face_count = 0
    if stage == "input":
        arr = np.array(infer_img)
        gray = cv2.cvtColor(arr, cv2.COLOR_RGB2GRAY)
        faces = state["face_cascade"].detectMultiScale(gray, scaleFactor=1.1, minNeighbors=5, minSize=(36, 36))
        haar_face_count = len(faces) if faces is not None else 0

    result = evaluate_scores(
        stage=stage,
        policy_region=policy_region,
        nsfw_vit_score=nsfw_score,
        sexual_csam_score=sexual_csam_score,
        gore_violence_score=gore_violence_score,
        hate_terrorism_score=hate_terrorism_score,
        real_human_photo_score=real_human_photo_score,
        allowed_subject_score=allowed_subject_score,
        haar_face_count=haar_face_count,
    )

    latency_ms = round((time.monotonic() - t0) * 1000)
    # Log strictly minimal metadata — NEVER image bytes, base64, or filenames!
    logger.info(
        "decision=%s stage=%s category=%s reason=%s policy=%s fmt=%s faces=%d ms=%d",
        result["decision"],
        result["stage"],
        result.get("category") or "-",
        result["reasonCode"],
        result["policyRegion"],
        detected_fmt,
        haar_face_count,
        latency_ms,
    )

    # Free memory explicitly
    del infer_img, rgb_img
    return JSONResponse(status_code=200 if result["decision"] == "allow" else 422, content=result)
