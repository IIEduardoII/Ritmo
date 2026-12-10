import json
import os
import re
import urllib.error
import urllib.request

DEFAULT_AI_API_URL = "https://api.groq.com/openai/v1/chat/completions"
DEFAULT_AI_MODEL = "openai/gpt-oss-120b"

VALID_ANIMATION_KEYS = [
    "bench_press",
    "fly",
    "pulldown",
    "row",
    "squat",
    "leg_press",
    "leg_extension",
    "leg_curl",
    "hinge",
    "shoulder_press",
    "lateral_raise",
    "biceps_curl",
    "triceps_ext",
    "crunch",
    "plank",
    "calf_raise",
    "cardio_stretch",
    "none",
]


class GroqAIError(Exception):
    pass


def _parse_key_text(raw: str) -> str:
    match = re.search(r"(?:gsk_|sk-)[A-Za-z0-9_-]+", raw)
    if match:
        return match.group(0)
    for line in raw.splitlines():
        line = line.strip()
        if not line or line.startswith("#"):
            continue
        for sep in ("=", ":"):
            if sep in line:
                _, val = line.split(sep, 1)
                val = val.strip().strip('"').strip("'")
                if val:
                    return val
        return line.strip('"').strip("'")
    return ""


def get_ai_api_url() -> str:
    return (os.getenv("AI_API_URL") or os.getenv("GROQ_API_URL") or DEFAULT_AI_API_URL).strip() or DEFAULT_AI_API_URL


def get_groq_api_key() -> str:
    env_key = (os.getenv("AI_API_KEY") or os.getenv("GROQ_API_KEY") or "").strip()
    if env_key:
        return env_key
    key_file = (os.getenv("AI_API_KEY_FILE") or os.getenv("GROQ_API_KEY_FILE") or "").strip()
    if key_file and os.path.isfile(key_file):
        try:
            with open(key_file, "r", encoding="utf-8") as f:
                return _parse_key_text(f.read())
        except OSError:
            return ""
    return ""


def get_groq_model() -> str:
    return (os.getenv("AI_MODEL") or os.getenv("GROQ_MODEL") or DEFAULT_AI_MODEL).strip() or DEFAULT_AI_MODEL


def is_groq_configured() -> bool:
    return bool(get_groq_api_key())


def generate_training_plan(prompt: str, exercises: list[dict], routines: list[dict], muscle_groups: list[str]) -> dict:
    api_key = get_groq_api_key()
    if not api_key:
        raise GroqAIError("Chave da API de IA não configurada no servidor.")

    api_url = get_ai_api_url()
    model = get_groq_model()

    # Contexto compacto para economizar tokens mesmo com 300+ exercícios no catálogo
    ex_lines = [f'{e["id"]}:{e["name"]}[{e["muscle_group"]}]' for e in exercises]
    rot_context = [
        {
            "id": r["id"],
            "name": r["name"],
            "target_muscle_groups": r["target_muscle_groups"],
            "items": [
                {
                    "exercise_id": it["exercise_id"],
                    "name": it["name"],
                    "sets": it["sets"],
                    "reps": it["reps"],
                    "rest": it["rest"],
                }
                for it in r["items"]
            ],
        }
        for r in routines
    ]

    system_prompt = (
        "Você é o assistente de treinos do aplicativo Ritmo (pt-BR). "
        "Seu trabalho é interpretar o pedido do usuário para CRIAR ou EDITAR exercícios e rotinas de treino, "
        "e também INICIAR um treino quando solicitado. "
        "Responda EXCLUSIVAMENTE com um objeto JSON válido seguindo exatamente este esquema:\n"
        "{\n"
        '  "summary": "Resumo curto em português do que será feito",\n'
        '  "create_exercises": [\n'
        "    {\n"
        '      "name": "Nome do exercício",\n'
        '      "muscle_group": "um dos grupos válidos",\n'
        '      "secondary_muscles": ["grupos secundários opcionais"],\n'
        '      "equipment": "Equipamento opcional",\n'
        '      "animation_key": "uma das chaves válidas de animação",\n'
        '      "instructions": "Dica curta e clara de postura e execução (1-2 frases)"\n'
        "    }\n"
        "  ],\n"
        '  "update_exercises": [\n'
        "    {\n"
        '      "id": 1,\n'
        '      "name": "Novo nome (opcional)",\n'
        '      "muscle_group": "grupo válido (opcional)",\n'
        '      "secondary_muscles": ["opcional"],\n'
        '      "equipment": "opcional",\n'
        '      "animation_key": "opcional",\n'
        '      "instructions": "opcional"\n'
        "    }\n"
        "  ],\n"
        '  "create_routines": [\n'
        "    {\n"
        '      "name": "Nome da rotina",\n'
        '      "target_muscle_groups": ["grupos válidos"],\n'
        '      "items": [\n'
        '        {"exercise_id": 1, "exercise_name": "Nome exato (se criado agora ou existente)", "sets": 3, "reps": 10, "rest": 90}\n'
        "      ]\n"
        "    }\n"
        "  ],\n"
        '  "update_routines": [\n'
        "    {\n"
        '      "id": 1,\n'
        '      "name": "Nome da rotina",\n'
        '      "target_muscle_groups": ["grupos válidos"],\n'
        '      "items": [\n'
        '        {"exercise_id": 1, "exercise_name": "Nome", "sets": 3, "reps": 10, "rest": 90}\n'
        "      ]\n"
        "    }\n"
        "  ],\n"
        '  "start_workout": null ou {"routine_id": 1, "routine_name": "Nome exato da rotina existente ou recém-criada"}\n'
        "}\n"
        f"Grupos musculares válidos: {', '.join(muscle_groups)}.\n"
        f"Chaves de animação válidas: {', '.join(VALID_ANIMATION_KEYS)}.\n"
        "Regras:\n"
        "- Sempre inclua as 4 listas (use [] quando não houver ação naquela categoria) e start_workout (null se o usuário não pediu para iniciar treino agora).\n"
        "- Prefira reutilizar exercise_id dos exercícios já cadastrados quando equivalentes.\n"
        "- Se criar um exercício novo em create_exercises e quiser usá-lo numa rotina, informe exercise_name igual ao name criado (e exercise_id null).\n"
        "- Se o usuário pedir para iniciar um treino (ex.: 'inicia treino A', 'começa treino de peito agora'), preencha start_workout com o routine_id da rotina existente ou routine_name igual ao nome da rotina criada em create_routines.\n"
        "- Para update_exercises e update_routines, use o id real informado no contexto.\n"
        "- sets: 1..20, reps: 1..1000, rest: 0..600 (em segundos).\n"
        "- Não prescreva cargas médicas nem diagnósticos; foque em planejamento de treino seguro."
    )

    user_message = (
        f"Exercícios cadastrados (formato id:Nome[grupo]):\n{', '.join(ex_lines)}\n\n"
        f"Rotinas cadastradas:\n{json.dumps(rot_context, ensure_ascii=False)}\n\n"
        f"Pedido do usuário:\n{prompt}"
    )

    payload = {
        "model": model,
        "temperature": 0.3,
        "max_tokens": 2048,
        "response_format": {"type": "json_object"},
        "messages": [
            {"role": "system", "content": system_prompt},
            {"role": "user", "content": user_message},
        ],
    }

    req = urllib.request.Request(
        api_url,
        data=json.dumps(payload).encode("utf-8"),
        headers={
            "Authorization": f"Bearer {api_key}",
            "Content-Type": "application/json",
            "User-Agent": "Ritmo/1.0.0-beta.2",
        },
        method="POST",
    )

    try:
        with urllib.request.urlopen(req, timeout=25) as resp:
            raw_body = resp.read().decode("utf-8")
    except urllib.error.HTTPError as e:
        status = e.code
        if status == 401:
            raise GroqAIError("Chave da API de IA inválida ou sem permissão.")
        if status == 429:
            raise GroqAIError("Limite da API de IA atingido momentaneamente. Tente novamente em instantes.")
        raise GroqAIError(f"A API de IA retornou erro HTTP {status}.")
    except urllib.error.URLError:
        raise GroqAIError("Não foi possível conectar à API de IA. Verifique a conexão com a internet.")
    except TimeoutError:
        raise GroqAIError("Tempo limite excedido ao consultar a API de IA.")

    try:
        envelope = json.loads(raw_body)
        content = envelope["choices"][0]["message"]["content"]
        parsed = json.loads(content)
    except (KeyError, IndexError, TypeError, json.JSONDecodeError):
        raise GroqAIError("A IA retornou uma resposta fora do formato esperado. Tente reformular o pedido.")

    if not isinstance(parsed, dict):
        raise GroqAIError("Resposta inválida da IA.")

    return _sanitize_plan(parsed, muscle_groups)


def _clean_group(value, muscle_groups: list[str]) -> str:
    g = str(value or "").strip().lower()
    return g if g in muscle_groups else "outro"


def _clean_groups_list(values, muscle_groups: list[str], exclude: str = "") -> list[str]:
    if isinstance(values, str):
        values = [v.strip() for v in values.split(",")]
    if not isinstance(values, list):
        return []
    out = []
    for v in values:
        g = str(v or "").strip().lower()
        if g in muscle_groups and g != exclude and g not in out:
            out.append(g)
    return out


def _clean_anim(value) -> str:
    k = str(value or "").strip().lower()
    return k if k in VALID_ANIMATION_KEYS else "cardio_stretch"


def _clean_int(value, default: int, lo: int, hi: int) -> int:
    try:
        n = int(value)
        return max(lo, min(hi, n))
    except (ValueError, TypeError):
        return default


def _sanitize_plan(plan: dict, muscle_groups: list[str]) -> dict:
    summary = str(plan.get("summary") or "Plano gerado pela IA.").strip()[:400]

    create_exercises = []
    for ex in plan.get("create_exercises") or []:
        if not isinstance(ex, dict):
            continue
        name = str(ex.get("name") or "").strip()[:100]
        if not name:
            continue
        mg = _clean_group(ex.get("muscle_group"), muscle_groups)
        sec = _clean_groups_list(ex.get("secondary_muscles"), muscle_groups, exclude=mg)
        create_exercises.append({
            "name": name,
            "muscle_group": mg,
            "secondary_muscles": ",".join(sec),
            "equipment": str(ex.get("equipment") or "").strip()[:100],
            "animation_key": _clean_anim(ex.get("animation_key")),
            "instructions": str(ex.get("instructions") or "").strip()[:600],
        })

    update_exercises = []
    for ex in plan.get("update_exercises") or []:
        if not isinstance(ex, dict):
            continue
        ex_id = ex.get("id")
        if not isinstance(ex_id, int) or ex_id < 1:
            continue
        entry = {"id": ex_id}
        if ex.get("name"):
            entry["name"] = str(ex["name"]).strip()[:100]
        if ex.get("muscle_group"):
            entry["muscle_group"] = _clean_group(ex["muscle_group"], muscle_groups)
        if "secondary_muscles" in ex and ex["secondary_muscles"] is not None:
            sec = _clean_groups_list(ex["secondary_muscles"], muscle_groups, exclude=entry.get("muscle_group", ""))
            entry["secondary_muscles"] = ",".join(sec)
        if "equipment" in ex and ex["equipment"] is not None:
            entry["equipment"] = str(ex["equipment"]).strip()[:100]
        if ex.get("animation_key"):
            entry["animation_key"] = _clean_anim(ex["animation_key"])
        if "instructions" in ex and ex["instructions"] is not None:
            entry["instructions"] = str(ex["instructions"]).strip()[:600]
        update_exercises.append(entry)

    def sanitize_items(raw_items):
        out = []
        for it in raw_items or []:
            if not isinstance(it, dict):
                continue
            ex_id = it.get("exercise_id")
            if not isinstance(ex_id, int) or ex_id < 1:
                ex_id = None
            ex_name = str(it.get("exercise_name") or it.get("name") or "").strip()[:100]
            if not ex_id and not ex_name:
                continue
            out.append({
                "exercise_id": ex_id,
                "exercise_name": ex_name,
                "sets": _clean_int(it.get("sets"), 3, 1, 20),
                "reps": _clean_int(it.get("reps"), 10, 1, 1000),
                "rest": _clean_int(it.get("rest"), 90, 0, 600),
            })
        return out[:25]

    create_routines = []
    for rot in plan.get("create_routines") or []:
        if not isinstance(rot, dict):
            continue
        name = str(rot.get("name") or "").strip()[:100]
        items = sanitize_items(rot.get("items"))
        if not name or not items:
            continue
        tmg = _clean_groups_list(rot.get("target_muscle_groups"), muscle_groups)
        create_routines.append({
            "name": name,
            "target_muscle_groups": ",".join(tmg),
            "items": items,
        })

    update_routines = []
    for rot in plan.get("update_routines") or []:
        if not isinstance(rot, dict):
            continue
        rot_id = rot.get("id")
        if not isinstance(rot_id, int) or rot_id < 1:
            continue
        items = sanitize_items(rot.get("items"))
        entry = {"id": rot_id}
        if rot.get("name"):
            entry["name"] = str(rot["name"]).strip()[:100]
        if "target_muscle_groups" in rot and rot["target_muscle_groups"] is not None:
            tmg = _clean_groups_list(rot["target_muscle_groups"], muscle_groups)
            entry["target_muscle_groups"] = ",".join(tmg)
        if items:
            entry["items"] = items
        update_routines.append(entry)

    start_workout = None
    sw = plan.get("start_workout")
    if isinstance(sw, dict):
        rid = sw.get("routine_id")
        if not isinstance(rid, int) or rid < 1:
            rid = None
        rname = str(sw.get("routine_name") or sw.get("name") or "").strip()[:100]
        if rid or rname:
            start_workout = {"routine_id": rid, "routine_name": rname}

    return {
        "summary": summary,
        "create_exercises": create_exercises,
        "update_exercises": update_exercises,
        "create_routines": create_routines,
        "update_routines": update_routines,
        "start_workout": start_workout,
    }


def suggest_exercise_metadata(exercise_name: str, muscle_groups: list[str]) -> dict:
    api_key = get_groq_api_key()
    if not api_key:
        raise GroqAIError("Chave da API de IA não configurada no servidor.")

    api_url = get_ai_api_url()
    model = get_groq_model()
    system_prompt = (
        "Você é um especialista em cinesiologia e musculação (pt-BR). "
        "Dado o nome de um exercício, identifique os músculos trabalhados, o equipamento típico, "
        "a animação mais próxima disponível e dicas claras de postura/execução correta.\n"
        "Responda EXCLUSIVAMENTE com um objeto JSON válido:\n"
        "{\n"
        '  "muscle_group": "grupo principal válido",\n'
        '  "secondary_muscles": ["grupos secundários válidos"],\n'
        '  "equipment": "Equipamento típico (curto)",\n'
        '  "animation_key": "chave de animação mais próxima ou none se nenhuma representar bem o exercício",\n'
        '  "instructions": "Explicação objetiva de postura e execução correta (2-3 frases curtas)"\n'
        "}\n"
        f"Grupos musculares válidos: {', '.join(muscle_groups)}.\n"
        f"Chaves de animação válidas: {', '.join(VALID_ANIMATION_KEYS)}."
    )

    payload = {
        "model": model,
        "temperature": 0.2,
        "max_tokens": 512,
        "response_format": {"type": "json_object"},
        "messages": [
            {"role": "system", "content": system_prompt},
            {"role": "user", "content": f"Exercício: {exercise_name}"},
        ],
    }

    req = urllib.request.Request(
        api_url,
        data=json.dumps(payload).encode("utf-8"),
        headers={
            "Authorization": f"Bearer {api_key}",
            "Content-Type": "application/json",
            "User-Agent": "Ritmo/1.0.0-beta.2",
        },
        method="POST",
    )

    try:
        with urllib.request.urlopen(req, timeout=20) as resp:
            envelope = json.loads(resp.read().decode("utf-8"))
        parsed = json.loads(envelope["choices"][0]["message"]["content"])
    except Exception as e:
        raise GroqAIError(f"Não foi possível consultar a IA para este exercício: {e}")

    if not isinstance(parsed, dict):
        raise GroqAIError("Resposta inválida da IA.")

    mg = _clean_group(parsed.get("muscle_group"), muscle_groups)
    sec = _clean_groups_list(parsed.get("secondary_muscles"), muscle_groups, exclude=mg)
    anim = _clean_anim(parsed.get("animation_key"))
    return {
        "muscle_group": mg,
        "secondary_muscles": sec,
        "equipment": str(parsed.get("equipment") or "").strip()[:100],
        "animation_key": anim,
        "instructions": str(parsed.get("instructions") or "").strip()[:800],
    }

