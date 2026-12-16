#!/usr/bin/env python3
"""
Pipeline ETL de Business Intelligence, Gobernanza y Fuente Única de Verdad (SSOT)
para ABM Estudio Contable.

Unifica en un único esquema dimensional y auditable:
  - outreach/prospects.json (prospección local verificada Comuna 4/5)
  - outreach/contactos_nuevos_estado_2026-10-26.csv (borradores aprobados)
  - outreach/recuperados_rebotes_y_cambios_2026-12-02.csv (rebotes recuperados vía web)
  - outreach/base_pendiente_de_envio_2026-11-02.csv (base histórica filtrada por calidad y Ley 25.326)
  - outreach/campaign-log.json y outreach/dlq.json (logs de envío y Dead Letter Queue)
  - marketing/seguimiento.csv (embudo CRM de oportunidades reales)
  - src/data/publishedNews.json y src/data/instagramKits.json (base editorial RAG / contenido)
"""
from __future__ import annotations

import csv
import json
import re
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parent.parent
EMAIL_RE = re.compile(r"^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$", re.IGNORECASE)
PUBLIC_SECTOR_RE = re.compile(r"\.(gob|gov|mil)(\.[a-z]{2})?$", re.IGNORECASE)
SOCIEDAD_RE = re.compile(r"\b(s\.?a\.?s\.?|s\.?r\.?l\.?|s\.?a\.?|sociedad|cooperativa|estatuto|igj)\b", re.IGNORECASE)
MONOTRIBUTO_RE = re.compile(r"\b(monotribut|profesional|independiente|autonom|freelance|personas)\b", re.IGNORECASE)


def is_valid_email(value: str | None) -> bool:
    clean = (value or "").strip().lower()
    if not clean or clean.startswith("-") or ".." in clean or len(clean) > 254:
        return False
    return bool(EMAIL_RE.match(clean))


def classify_segment(rubro: str = "", angulo: str = "", category: str = "", empresa: str = "") -> str:
    text = f"{rubro} {angulo} {category} {empresa}"
    if SOCIEDAD_RE.search(text):
        return "Sociedades y Cooperativas"
    if MONOTRIBUTO_RE.search(text):
        return "Monotributo y Profesionales"
    return "PyMEs, Comercios e Industrias"


def read_json_safe(rel_path: str, fallback: Any = None) -> Any:
    target = ROOT / rel_path
    if not target.exists():
        return [] if fallback is None else fallback
    try:
        return json.loads(target.read_text(encoding="utf-8"))
    except Exception:
        return [] if fallback is None else fallback


def read_csv_safe(rel_path: str) -> list[dict[str, str]]:
    target = ROOT / rel_path
    if not target.exists():
        return []
    with target.open("r", encoding="utf-8-sig", newline="") as handle:
        reader = csv.DictReader(handle)
        return [{(k or "").strip(): (v or "").strip() for k, v in row.items()} for row in reader]


def run_data_quality_checks(
    local_prospects: list[dict[str, Any]],
    legacy_pending: list[dict[str, str]],
    recovered_rows: list[dict[str, str]],
    published_news: list[dict[str, Any]],
    crm_rows: list[dict[str, str]],
) -> dict[str, Any]:
    issues: list[dict[str, str]] = []
    seen_emails: set[str] = set()
    duplicate_emails = 0
    invalid_emails = 0
    public_sector_restricted = 0
    missing_company_names = 0

    def inspect_contact(source_name: str, row: dict[str, Any], email_field: str, company_field: str) -> None:
        nonlocal duplicate_emails, invalid_emails, public_sector_restricted, missing_company_names
        raw_email = str(row.get(email_field) or "").strip().lower()
        company = str(row.get(company_field) or "").strip()
        if not company:
            missing_company_names += 1
            if len(issues) < 25:
                issues.append({
                    "severity": "medium",
                    "source": source_name,
                    "rule": "NOT_NULL_COMPANY",
                    "detail": f"Registro sin razón social ({raw_email or 'sin email'})",
                })
        if not is_valid_email(raw_email):
            invalid_emails += 1
            if len(issues) < 25:
                issues.append({
                    "severity": "high",
                    "source": source_name,
                    "rule": "VALID_EMAIL_FORMAT",
                    "detail": f'Email inválido detectado: "{raw_email or "vacío"}" ({company or "sin nombre"})',
                })
            return
        domain = raw_email.split("@", 1)[1] if "@" in raw_email else ""
        if PUBLIC_SECTOR_RE.search(domain):
            public_sector_restricted += 1
            if len(issues) < 25:
                issues.append({
                    "severity": "medium",
                    "source": source_name,
                    "rule": "B2B_DOMAIN_POLICY",
                    "detail": f"Dominio estatal excluido de prospección comercial B2B: {raw_email}",
                })
        dedupe_key = f"{source_name}:{raw_email}"
        if dedupe_key in seen_emails:
            duplicate_emails += 1
        else:
            seen_emails.add(dedupe_key)

    for row in local_prospects:
        inspect_contact("prospects.json", row, "email", "empresa")
    for row in legacy_pending:
        inspect_contact("base_pendiente_csv", row, "email", "empresa")
    for row in recovered_rows:
        inspect_contact("recuperados_csv", row, "email_actual", "empresa")

    for row in crm_rows:
        if not row.get("oportunidad_id") or not row.get("estado"):
            issues.append({
                "severity": "high",
                "source": "seguimiento.csv",
                "rule": "CRM_SCHEMA_INTEGRITY",
                "detail": "Oportunidad sin ID o estado válido",
            })

    news_missing_source = 0
    for article in published_news:
        sources = article.get("sources") or []
        first_url = (sources[0].get("url") if sources and isinstance(sources[0], dict) else "") or ""
        if not str(first_url).startswith("https://"):
            news_missing_source += 1
            issues.append({
                "severity": "high",
                "source": "publishedNews.json",
                "rule": "VERIFIED_HTTPS_SOURCE",
                "detail": f"Nota sin fuente HTTPS verificada: {article.get('id', 'sin-id')}",
            })

    total_inspected = (
        len(local_prospects)
        + len(legacy_pending)
        + len(recovered_rows)
        + len(published_news)
        + len(crm_rows)
    )
    total_anomalies = invalid_emails + duplicate_emails + missing_company_names + news_missing_source
    quality_score = (
        round(max(0.0, min(100.0, (1.0 - total_anomalies / total_inspected) * 100.0)), 2)
        if total_inspected > 0
        else 100.0
    )

    return {
        "totalInspected": total_inspected,
        "qualityScore": quality_score,
        "passedHardAssertions": news_missing_source == 0 and all(is_valid_email(p.get("email")) for p in local_prospects),
        "counters": {
            "invalidEmails": invalid_emails,
            "duplicateEmails": duplicate_emails,
            "publicSectorRestricted": public_sector_restricted,
            "missingCompanyNames": missing_company_names,
            "newsMissingSource": news_missing_source,
        },
        "sampleIssues": issues[:15],
    }


def build_bi_snapshot(generated_at: str | None = None) -> dict[str, Any]:
    local_prospects = read_json_safe("outreach/prospects.json", [])
    local_draft_states = read_csv_safe("outreach/contactos_nuevos_estado_2026-10-26.csv")
    recovered_rows = read_csv_safe("outreach/recuperados_rebotes_y_cambios_2026-12-02.csv")
    legacy_pending = read_csv_safe("outreach/base_pendiente_de_envio_2026-11-02.csv")
    campaign_log = read_json_safe("outreach/campaign-log.json", [])
    dlq_entries = read_json_safe("outreach/dlq.json", [])
    crm_rows = read_csv_safe("marketing/seguimiento.csv")
    published_news = read_json_safe("src/data/publishedNews.json", [])
    instagram_kits = read_json_safe("src/data/instagramKits.json", [])

    draft_by_email = {
        row["email"].strip().lower(): row
        for row in local_draft_states
        if row.get("email")
    }

    master_accounts: dict[str, dict[str, Any]] = {}

    for p in local_prospects:
        email = str(p.get("email") or "").strip().lower()
        if not is_valid_email(email):
            continue
        draft_info = draft_by_email.get(email)
        stage = (
            "contactado"
            if p.get("estado") == "enviado"
            else ("borrador_listo" if draft_info and draft_info.get("estado") == "BORRADOR" else "prospecto_verificado")
        )
        master_accounts[email] = {
            "accountId": p.get("id"),
            "empresa": p.get("empresa"),
            "email": email,
            "barrio": p.get("barrio") or "CABA (General)",
            "rubro": p.get("rubro") or "Servicios / Comercio",
            "angulo": p.get("angulo") or "asesoramiento_general",
            "segmento": classify_segment(
                rubro=str(p.get("rubro") or ""),
                angulo=str(p.get("angulo") or ""),
                empresa=str(p.get("empresa") or ""),
            ),
            "origen": "Prospección Local CABA Sur",
            "stage": stage,
            "privacyCompliance": "Ley 25.326 Art. 27 (opt-out activo)",
        }

    for rec in recovered_rows:
        email = str(rec.get("email_actual") or "").strip().lower()
        if not is_valid_email(email):
            continue
        enviado = str(rec.get("estado_reenvio") or "").upper().startswith("ENVIADO")
        if email in master_accounts:
            if enviado:
                master_accounts[email]["stage"] = "contactado"
            continue
        master_accounts[email] = {
            "accountId": f"REC-{len(master_accounts) + 1}",
            "empresa": rec.get("empresa"),
            "email": email,
            "barrio": "AMBA / Corporativo",
            "rubro": "Sociedades y PyMEs",
            "angulo": "sociedades_y_cumplimiento",
            "segmento": classify_segment(empresa=str(rec.get("empresa") or ""), rubro="Sociedades"),
            "origen": (
                "Respuesta de bandeja (cambio de contacto)"
                if rec.get("categoria") == "cambio_de_mail_respuesta"
                else "Recuperación de rebote vía web oficial"
            ),
            "stage": "contactado" if enviado else "borrador_listo",
            "privacyCompliance": "Ley 25.326 Art. 27 + Decreto 1558/2001",
        }

    valid_legacy_b2b = 0
    for leg in legacy_pending:
        email = str(leg.get("email") or "").strip().lower()
        if not is_valid_email(email):
            continue
        domain = email.split("@", 1)[1]
        if PUBLIC_SECTOR_RE.search(domain):
            continue
        valid_legacy_b2b += 1
        if email not in master_accounts:
            master_accounts[email] = {
                "accountId": f"LEG-{leg.get('id') or valid_legacy_b2b}",
                "empresa": leg.get("empresa"),
                "email": email,
                "barrio": "Base Histórica Declarada",
                "rubro": "General",
                "angulo": "asesoramiento_general",
                "segmento": classify_segment(empresa=str(leg.get("empresa") or "")),
                "origen": "Base histórica en revisión de consentimiento",
                "stage": "backlog_historico",
                "privacyCompliance": "Requiere validación individual previa al envío",
            }

    accounts = list(master_accounts.values())
    by_barrio = Counter()
    by_angle = Counter()
    by_segment = Counter()
    by_stage = Counter()

    for acc in accounts:
        by_stage[acc["stage"]] += 1
        by_segment[acc["segmento"]] += 1
        if acc["origen"] == "Prospección Local CABA Sur":
            by_barrio[acc["barrio"]] += 1
            by_angle[acc["angulo"]] += 1

    ok_logs_emails = {
        str(item.get("email") or "").strip().lower()
        for item in campaign_log
        if item.get("status") == "ok" and item.get("email")
    }
    contacted_emails = {a["email"] for a in accounts if a["stage"] == "contactado"}
    unique_contacted = len(contacted_emails | ok_logs_emails)
    drafts_ready = sum(1 for a in accounts if a["stage"] == "borrador_listo")
    active_conversations = sum(
        1 for r in crm_rows if (r.get("estado") or "").lower() in {"consulta", "conversacion", "reunion"}
    )
    proposals_sent = sum(1 for r in crm_rows if (r.get("estado") or "").lower() == "propuesta")
    closed_clients = sum(1 for r in crm_rows if (r.get("estado") or "").lower() == "cliente")

    news_by_category = Counter(str(item.get("category") or "General") for item in published_news)
    quality = run_data_quality_checks(local_prospects, legacy_pending, recovered_rows, published_news, crm_rows)

    def sorted_pairs(counter: Counter) -> list[dict[str, Any]]:
        return [{"label": k, "count": v} for k, v in counter.most_common()]

    return {
        "schemaVersion": "1.0.0",
        "generatedAt": generated_at or datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
        "ssotSummary": {
            "totalUniqueAccounts": len(accounts),
            "verifiedLocalAccounts": len(local_prospects),
            "recoveredBounceAccounts": len(recovered_rows),
            "cleanHistoricalBacklog": valid_legacy_b2b,
            "dlqPendingCount": len(dlq_entries),
            "crmTrackedOpportunities": len(crm_rows),
        },
        "funnel": [
            {
                "step": "1. Universo SSOT Depurado",
                "count": len(accounts),
                "note": "Cuentas B2B únicas deduplicadas y filtradas por calidad/dominio",
            },
            {
                "step": "2. Prospectos Locales + Recuperados Activos",
                "count": len(local_prospects) + len(recovered_rows),
                "note": "Comuna 4/5 + rebotes corregidos con fuente web verificada",
            },
            {
                "step": "3. Borradores Personalizados Listos",
                "count": drafts_ready,
                "note": "Pre-aprobados con ángulo contable por rubro",
            },
            {
                "step": "4. Contactados Efectivos (Email B2B)",
                "count": unique_contacted,
                "note": "Envíos confirmados con trazabilidad e idempotencia",
            },
            {
                "step": "5. Consultas / Conversaciones CRM",
                "count": active_conversations,
                "note": "Registradas en marketing/seguimiento.csv",
            },
            {
                "step": "6. Propuestas & Clientes Confirmados",
                "count": proposals_sent + closed_clients,
                "note": f"{proposals_sent} propuestas · {closed_clients} clientes cerrados",
            },
        ],
        "dimensions": {
            "localByBarrio": sorted_pairs(by_barrio),
            "localByAngle": sorted_pairs(by_angle),
            "universeBySegment": sorted_pairs(by_segment),
            "universeByStage": sorted_pairs(by_stage),
        },
        "contentAndAiReadiness": {
            "publishedArticlesCount": len(published_news),
            "instagramKitsCount": len(instagram_kits),
            "articlesByCategory": dict(news_by_category),
            "ragGroundingReady": len(published_news) > 0 and quality["counters"]["newsMissingSource"] == 0,
        },
        "dataQuality": quality,
        "governance": {
            "lawCompliance": "Ley 25.326 (Protección de Datos Personales Argentina) · Art. 27 & Decreto 1558/2001",
            "securityControls": [
                "Deduplicación determinística por clave canónica de email",
                "Exclusión automática de emails malformados y dominios gubernamentales (.gob.ar) del backlog B2B",
                "Separación estricta entre contactos verificados públicamente y base histórica sin constancia individual",
                "Sin almacenamiento de claves fiscales ni PII sensible en frontend",
            ],
        },
    }


def main() -> None:
    snapshot = build_bi_snapshot()
    out_path = ROOT / "src" / "data" / "biSnapshot.json"
    out_path.parent.mkdir(parents=True, exist_ok=True)
    if out_path.exists():
        try:
            existing = json.loads(out_path.read_text(encoding="utf-8"))
            if {**existing, "generatedAt": None} == {**snapshot, "generatedAt": None}:
                print(f"INFO Snapshot SSOT sin cambios en {out_path} (se conserva generatedAt={existing.get('generatedAt')})")
                return
        except Exception:
            pass
    out_path.write_text(json.dumps(snapshot, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    summary = snapshot["ssotSummary"]
    dq = snapshot["dataQuality"]
    print(f"OK Snapshot SSOT generado en {out_path}")
    print(f"  - Cuentas B2B unicas (SSOT): {summary['totalUniqueAccounts']}")
    print(f"  - Prospectos locales CABA Sur: {summary['verifiedLocalAccounts']}")
    print(f"  - Rebotes recuperados: {summary['recoveredBounceAccounts']}")
    print(
        f"  - Data Quality Score: {dq['qualityScore']}% "
        f"(invalidEmails={dq['counters']['invalidEmails']}, "
        f"publicSector={dq['counters']['publicSectorRestricted']}, "
        f"duplicates={dq['counters']['duplicateEmails']})"
    )


if __name__ == "__main__":
    main()
