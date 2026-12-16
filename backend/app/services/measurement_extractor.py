import re
from typing import Dict, Any, List, Optional

# Physiological Anthropometric Bounds (in cm)
MEASUREMENT_BOUNDS = {
    "chest_cm": {"min": 60, "max": 160, "label": "Chest / Bust"},
    "waist_cm": {"min": 50, "max": 150, "label": "Waistline"},
    "shoulder_cm": {"min": 32, "max": 65, "label": "Shoulder Width"},
    "neck_cm": {"min": 28, "max": 55, "label": "Neck Circumference"},
    "hip_cm": {"min": 65, "max": 160, "label": "Hips / Seat"},
    "inseam_cm": {"min": 55, "max": 110, "label": "Inseam (Inner Leg)"},
    "thigh_cm": {"min": 38, "max": 95, "label": "Thigh Circumference"},
    "arm_length_cm": {"min": 45, "max": 85, "label": "Arm / Sleeve Length"},
    "sleeve_length_cm": {"min": 45, "max": 85, "label": "Sleeve Length"},
    "height_cm": {"min": 120, "max": 230, "label": "Total Height"}
}

# English & Hindi/Hinglish aliases for dimensions
DIMENSION_ALIASES = {
    "chest_cm": [
        "chest", "bust", "pecs", "chess", "chast", "around chest", "chest size",
        "chhati", "seena", "chaati", "chest measurement"
    ],
    "waist_cm": [
        "waist", "waistline", "waste", "stomach", "belly", "around waist",
        "kamar", "pet", "waist measurement"
    ],
    "shoulder_cm": [
        "shoulder", "shoulders", "shoulder width", "across shoulders", "sholder",
        "kandha", "kandhe", "kandho"
    ],
    "neck_cm": [
        "neck", "collar", "around neck", "neck circumference", "neck size",
        "gala", "gale", "kanth"
    ],
    "hip_cm": [
        "hip", "hips", "seat", "buttocks", "around hips", "kulhe", "hips size"
    ],
    "inseam_cm": [
        "inseam", "in seam", "inner leg", "crotch to ankle", "pant length",
        "pair", "taang", "inside leg"
    ],
    "thigh_cm": [
        "thigh", "thighs", "around thigh", "thigh circumference", "upper leg",
        "jaangh", "jangh", "raan"
    ],
    "arm_length_cm": [
        "arm length", "arm", "arms", "sleeve", "sleeves", "sleeve length",
        "baanh", "bazu", "haath"
    ],
    "sleeve_length_cm": [
        "sleeve", "sleeves", "sleeve length", "arm length", "cuff length",
        "baanh", "bazu"
    ],
    "height_cm": [
        "height", "tall", "stature", "lambai", "kad", "kadd"
    ]
}

# Number words mapping (English + Hindi transliteration)
NUMBER_WORDS = {
    # English
    "zero": 0, "one": 1, "two": 2, "three": 3, "four": 4, "five": 5, "six": 6, "seven": 7, "eight": 8, "nine": 9,
    "ten": 10, "eleven": 11, "twelve": 12, "thirteen": 13, "fourteen": 14, "fifteen": 15, "sixteen": 16,
    "seventeen": 17, "eighteen": 18, "nineteen": 19, "twenty": 20, "thirty": 30, "forty": 40, "fifty": 50,
    "sixty": 60, "seventy": 70, "eighty": 80, "ninety": 90, "hundred": 100, "half": 0.5,
    # Hindi / Hinglish numerals
    "ek": 1, "do": 2, "teen": 3, "chaar": 4, "paanch": 5, "chhe": 6, "saat": 7, "aath": 8, "nau": 9, "das": 10,
    "bees": 20, "tees": 30, "chaalis": 40, "pachaas": 50, "saath": 60, "sattar": 70, "assi": 80, "nabbe": 90,
    "sau": 100, "athaanve": 98, "athaanvey": 98, "bayaanve": 92, "bayaanvey": 92, "chhiyaanve": 96
}

_CLAUSE_SPLIT_RE = re.compile(r"\s*(?:,|\.(?!\d))\s*|\b(?:and|aur|also|then)\b")


def parse_spoken_number(text_segment: str) -> Optional[float]:
    """Extracts a numeric float from digits or spoken words (including 'point' decimals)."""
    if not text_segment:
        return None

    digit_match = re.search(r"(\d+(?:\.\d+)?)", text_segment)
    if digit_match:
        try:
            return float(digit_match.group(1))
        except ValueError:
            pass

    words = [w for w in re.split(r"[\s-]+", text_segment.lower()) if w]
    integer_part = 0.0
    decimal_digits: List[str] = []
    in_decimal = False
    found = False

    for w in words:
        if w == "point":
            if found or any(nw in NUMBER_WORDS for nw in words):
                in_decimal = True
            continue

        if w not in NUMBER_WORDS:
            continue

        val = NUMBER_WORDS[w]
        found = True
        if in_decimal:
            if isinstance(val, int) and 0 <= val <= 9:
                decimal_digits.append(str(val))
            elif isinstance(val, int):
                decimal_digits.append(str(val))
        elif val == 100:
            integer_part = (integer_part or 1.0) * 100.0
        else:
            integer_part += val

    if not found:
        return None

    if decimal_digits:
        try:
            result = float(f"{int(integer_part)}.{''.join(decimal_digits)}")
        except ValueError:
            result = float(integer_part)
    else:
        result = float(integer_part)

    return result if result > 0 else None


def _match_dimension(text: str, default_dimension: str) -> str:
    """Return the dimension key matching the longest alias in text, or default_dimension."""
    matched_dimension = None
    longest_alias = 0

    for dim_key, aliases in DIMENSION_ALIASES.items():
        for alias in aliases:
            pattern = rf"(^|\s|[^a-zA-Z0-9]){re.escape(alias)}($|\s|[^a-zA-Z0-9])"
            if re.search(pattern, text) and len(alias) > longest_alias:
                matched_dimension = dim_key
                longest_alias = len(alias)

    return matched_dimension or default_dimension


def _build_measurement(clause: str, dim_key: str, value: float) -> Dict[str, Any]:
    """Convert raw numeric value into cm (with inch detection) and validate bounds."""
    unit = "cm"
    bounds = MEASUREMENT_BOUNDS.get(dim_key, {"min": 40, "max": 200, "label": "Measurement"})

    if re.search(r"\b(inch|inches|inche)\b", clause):
        unit = "inches"
        value_cm = round(value * 2.54, 1)
    elif value < bounds["min"] and bounds["min"] <= (value * 2.54) <= bounds["max"]:
        # Smart Inch Auto-detection (e.g. "waist 32" -> 32 inches = 81.3 cm)
        unit = "inches"
        value_cm = round(value * 2.54, 1)
    else:
        value_cm = round(value, 1)

    is_valid = bounds["min"] <= value_cm <= bounds["max"]
    warning = (
        None
        if is_valid
        else f"{bounds['label']} of {value_cm} cm is outside typical physiological range ({bounds['min']} - {bounds['max']} cm)."
    )

    return {
        "dimensionKey": dim_key,
        "dimensionLabel": bounds["label"],
        "value_cm": value_cm,
        "originalValue": value,
        "unitSpoken": unit,
        "isValid": is_valid,
        "warning": warning,
        "bounds": bounds,
        "clauseText": clause,
    }


def extract_measurements(transcript: str, default_dimension: str = "chest_cm") -> Dict[str, Any]:
    """
    Parses spoken natural language transcript into structured biometric measurements.
    Supports single or multiple measurements in a single utterance:
    Example: "My chest is 98 centimetres and my waist is 82 centimetres."
    """
    if not transcript or not isinstance(transcript, str):
        return {
            "success": False,
            "intent": "empty",
            "transcript": "",
            "measurements": []
        }

    clean = transcript.lower().strip()
    has_numeric_value = parse_spoken_number(clean) is not None

    # 1. Detect Confirmation Intent (English + Hindi/Hinglish)
    if (
        not has_numeric_value
        and re.search(r"\b(confirm|yes|correct|save|lock it|good|that is right|approve|done|proceed|sahi hai|haan|theek hai|bilkul)\b", clean)
    ):
        return {
            "success": True,
            "intent": "confirm",
            "transcript": transcript,
            "measurements": []
        }

    # 2. Detect Rejection Intent
    if (
        not has_numeric_value
        and re.search(r"\b(cancel|no|wrong|redo|clear|stop|reject|repeat|nahi|galat|dobara|badlo)\b", clean)
    ):
        return {
            "success": True,
            "intent": "reject",
            "transcript": transcript,
            "measurements": []
        }

    # 3. Multi-Clause Splitting (preserves decimal numbers like 98.5 while splitting on commas/periods/conjunctions)
    clauses = [c.strip() for c in _CLAUSE_SPLIT_RE.split(clean) if c and c.strip()]
    if not clauses:
        clauses = [clean]

    detected_measurements: List[Dict[str, Any]] = []

    for clause in clauses:
        value = parse_spoken_number(clause)
        if value is None:
            continue
        dim_key = _match_dimension(clause, default_dimension)
        detected_measurements.append(_build_measurement(clause, dim_key, value))

    # If multi-clause failed to find numbers, try full string fallback
    if not detected_measurements and has_numeric_value:
        full_value = parse_spoken_number(clean)
        if full_value is not None:
            dim_key = _match_dimension(clean, default_dimension)
            detected_measurements.append(_build_measurement(clean, dim_key, full_value))

    # Build natural, conversational confirmation prompt for TTS
    confirmation_prompt = ""
    if detected_measurements:
        phrases = []
        for m in detected_measurements:
            if m["isValid"]:
                spoken_dim = m["dimensionLabel"].replace(" / ", " and ").split(" (")[0]
                val = m["value_cm"]
                spoken_val = str(int(val)) if float(val).is_integer() else str(val)
                phrases.append(f"{spoken_dim} is {spoken_val} centimetres")
        if phrases:
            confirmation_prompt = "Your " + " and ".join(phrases) + ". Is that correct?"

    return {
        "success": len(detected_measurements) > 0,
        "intent": "measurement" if detected_measurements else "unknown",
        "transcript": transcript,
        "measurements": detected_measurements,
        "primaryMeasurement": detected_measurements[0] if detected_measurements else None,
        "confirmationPrompt": confirmation_prompt
    }
