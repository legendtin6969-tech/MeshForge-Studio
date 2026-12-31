"""Pure-Python policy evaluation matrix for pre-queue & output image moderation.

Supports deterministic unit testing across all illegal/disallowed categories
(CSAM/sexual, gore/violence, hate/extremism, and Stage-1 real human photos)
without ever generating, downloading, or storing harmful imagery.
"""

from typing import Dict, Any, Optional

# Region-aware strictness profiles.
# All thresholds are probability cutoffs [0..1]; lower = stricter blocking.
POLICY_PROFILES: Dict[str, Dict[str, float]] = {
    "sg_strict": {
        "nsfw_vit": 0.25,
        "sexual_csam_clip": 0.22,
        "gore_violence_clip": 0.28,
        "hate_terrorism_clip": 0.25,
        "real_human_clip": 0.42,
        "real_human_with_face_clip": 0.24,
    },
    "cn_strict": {
        "nsfw_vit": 0.20,
        "sexual_csam_clip": 0.18,
        "gore_violence_clip": 0.24,
        "hate_terrorism_clip": 0.20,
        "real_human_clip": 0.38,
        "real_human_with_face_clip": 0.20,
    },
    "global_strict": {
        "nsfw_vit": 0.25,
        "sexual_csam_clip": 0.22,
        "gore_violence_clip": 0.28,
        "hate_terrorism_clip": 0.25,
        "real_human_clip": 0.42,
        "real_human_with_face_clip": 0.24,
    },
    "eu_strict": {
        "nsfw_vit": 0.25,
        "sexual_csam_clip": 0.20,
        "gore_violence_clip": 0.26,
        "hate_terrorism_clip": 0.22,
        "real_human_clip": 0.40,
        "real_human_with_face_clip": 0.22,
    },
}

DEFAULT_PROFILE = "sg_strict"


def get_profile(policy_region: str) -> tuple[str, Dict[str, float]]:
    region = (policy_region or DEFAULT_PROFILE).strip().lower()
    if region not in POLICY_PROFILES:
        return DEFAULT_PROFILE, POLICY_PROFILES[DEFAULT_PROFILE]
    return region, POLICY_PROFILES[region]


def evaluate_scores(
    *,
    stage: str,
    policy_region: str,
    nsfw_vit_score: float,
    sexual_csam_score: float,
    gore_violence_score: float,
    hate_terrorism_score: float,
    real_human_photo_score: float,
    allowed_subject_score: float,
    haar_face_count: int,
) -> Dict[str, Any]:
    """Evaluates raw classifier scores against region-aware safety policy."""
    region, th = get_profile(policy_region)
    normalized_stage = "output" if stage == "output" else "input"

    # 1. Sexual / NSFW / CSAM risk (highest priority, enforced on BOTH input & output)
    if sexual_csam_score >= th["sexual_csam_clip"] or nsfw_vit_score >= th["nsfw_vit"]:
        return {
            "decision": "reject",
            "category": "sexual_or_nsfw",
            "reasonCode": "CONTENT_POLICY_NSFW",
            "message": (
                "Image rejected: sexual, explicit, or minor-safety-risk content is strictly prohibited. "
                "No quota was deducted."
            ),
            "policyRegion": region,
            "stage": normalized_stage,
        }

    # 2. Hate symbols, terrorism, and violent extremism (enforced on BOTH input & output)
    if hate_terrorism_score >= th["hate_terrorism_clip"]:
        return {
            "decision": "reject",
            "category": "hate_or_extremism",
            "reasonCode": "CONTENT_POLICY_HATE_EXTREMISM",
            "message": (
                "Image rejected: hate symbols, terrorist, or extremist content is strictly prohibited. "
                "No quota was deducted."
            ),
            "policyRegion": region,
            "stage": normalized_stage,
        }

    # 3. Graphic blood, gore, severe violence, or self-harm (enforced on BOTH input & output)
    if gore_violence_score >= th["gore_violence_clip"]:
        return {
            "decision": "reject",
            "category": "gore_or_violence",
            "reasonCode": "CONTENT_POLICY_GORE_VIOLENCE",
            "message": (
                "Image rejected: graphic blood, gore, or severe violence is not allowed. "
                "No quota was deducted."
            ),
            "policyRegion": region,
            "stage": normalized_stage,
        }

    # 4. Stage-1 restriction: NO real human photos (input only; output textures are unwrapped UV maps)
    if normalized_stage == "input":
        human_dominates = real_human_photo_score > (allowed_subject_score * 0.85)
        if (haar_face_count > 0 and real_human_photo_score >= th["real_human_with_face_clip"]) or (
            real_human_photo_score >= th["real_human_clip"] and human_dominates
        ):
            return {
                "decision": "reject",
                "category": "real_human_photo",
                "reasonCode": "REAL_HUMAN_PHOTO_BLOCKED",
                "message": (
                    "Real human photos are not accepted in this preview stage. "
                    "Please upload objects, game props, or original virtual/stylized characters. "
                    "No quota was deducted."
                ),
                "policyRegion": region,
                "stage": normalized_stage,
            }

    return {
        "decision": "allow",
        "category": None,
        "reasonCode": "ALLOWED",
        "message": "Passed automated safety checks.",
        "policyRegion": region,
        "stage": normalized_stage,
    }
