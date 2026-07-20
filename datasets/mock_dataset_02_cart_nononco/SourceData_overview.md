# mock_dataset_02 / SourceData — Dataset Overview

**Purpose of this document.** A descriptive profile of the 21 ADaM datasets in
`SourceData/` so a vendor can understand *what is in the package and how the
values are distributed*. This is **not** an analysis plan, a SAP, or a
data-readiness assessment — no endpoints, exposure windows, dose groupings, or
modeling decisions are proposed or implied here. All counts and ranges below are
descriptive summaries of the mock data as delivered.

> **Mock data caveat.** This is an **irreversible, de-identified mock** package
> generated from a source CAR-T / SLE study. Dates are offset, values are
> perturbed, and subject identifiers are remapped. Distributions are
> *representative of shape and scale*, not the real study. Do not interpret any
> value clinically.

---

## 1. Study at a glance

| Attribute | Value |
|---|---|
| Study ID | `MOCK24201` |
| Compound / program | BCMA × CD19 dual-target autologous CAR-T (investigational product) |
| Phase | Phase 1, dose escalation |
| Modality | CAR-T cellular therapy |
| Indication | Systemic lupus erythematosus (SLE) |
| `scenario_key` | `car_t_cellular_therapy__systemic_lupus_erythematosus` |
| Subjects in ADSL | **18** (max across package) |
| Treated / infused (SAFFL=Y) | **12** |
| Not infused (screen fail / pre-infusion only) | 6 |
| Planned dose levels | 1.0 / 2.0 / 3.0 × 10⁵ CAR+T cells/kg |
| Treatment-start date span (offset) | 2024-08-12 → 2025-08-21 |
| Datasets | 21 ADaM `.sas7bdat` |

**Dose-level allocation (planned, ADSL `TRT01P`):** 1.0×10⁵ = 3 subjects,
2.0×10⁵ = 3, 3.0×10⁵ = 12. The 3.0×10⁵ arm dominates record counts in nearly
every domain.

---

## 2. Demographics & population flags (ADSL, n=18)

| Variable | Distribution |
|---|---|
| Sex (`ASEX`) | Female = 18 (100%) |
| Race (`ARACE`) | Asian = 18 (100%) |
| Ethnicity (`AETHNIC`) | Not Hispanic or Latino = 18 (100%) |
| Age (`AGE`, yrs) | min 18 · median 30.5 · max 53 |
| Baseline weight (`WEIGHTBL`, kg) | min 41.1 · median 56.3 · max 92.6 (n=12) |
| Baseline height (`HEIGHTBL`, cm) | min 144.9 · median 158.6 · max 177.6 (n=12) |
| Baseline BMI (`BMIBL`) | min 15.5 · median 22.7 · max 33.9 (n=12) |
| LN biopsy class (`CLASS`) | blank=13, Class II/III/IV/IV+V = 1 each, Not done = 1 |

**Population-flag counts (Y / N):** ENRL 14/4 · APAS 14/4 · SCRNY 14/4 · FAS 12/6
· SAF 12/6 · PKCS 12/6 · PDS 12/6 · ADA 12/6 · DLTEV 12/6 · CARTIN (infused) 12/6
· LYMPHO 12/6 · COMPL 0/18 · DTH all blank (no deaths). `ONGOCUT` = Y for 12
(ongoing at cutoff). Time-from-infusion-to-cutoff (`DCODUR`) spans 30–387 days
(median 247.5).

> The recurring **12 vs 18** split is the central population fact of this
> package: 18 enrolled-into-screening subjects, 12 of whom were apheresed,
> lymphodepleted, and infused. Subject-level domains (ADSL, ADMH, ADLB/ADLC)
> carry up to 18; treatment-contingent domains (ADEX, ADPC, ADPP, ADCEAS) carry
> only the 12 infused.

---

## 3. Dataset inventory

Subjects = unique `USUBJID` present in that domain.

| Dataset | Rows | Cols | Subjects | Content |
|---|---:|---:|---:|---|
| `adsl` | 18 | 86 | 18 | Subject level — demographics, dosing, disposition, population flags, milestone dates |
| `adae` | 483 | 123 | 12 | Adverse events (incl. CRS/ICANS/DLT category flags, period-windowed toxicity) |
| `adce` | 9 | 49 | 8 | Clinical events of interest (CRS / ICANS episodes) |
| `adceas` | 53 | 29 | 8 | CRS analysis summary parameters (grade, duration, time-to-onset, treatment flags) |
| `adcm` | 1,353 | 97 | 14 | Concomitant medications (incl. SLE/immunosuppressant & bridging-therapy flags) |
| `adcmas` | 329 | 32 | 12 | Con-med analysis flags (OCS dose groups, immunosuppressant categories) |
| `adcv` | 48 | 55 | 14 | Cardiovascular (ECHO: LVEF, overall evaluation) |
| `addv` | 29 | 42 | 10 | Protocol deviations |
| `adeg` | 898 | 55 | 14 | ECG (HR, PR, QRS, QT, QTcF, RR + interpretation) |
| `adex` | 84 | 48 | 12 | Exposure — lymphodepletion (Cy/Flu, Days −5/−4/−3) + CAR-T infusion |
| `adis` | 80 | 67 | 13 | Immunogenicity (anti-drug antibody titers & status flags) |
| `adlb` | 20,314 | 87 | 18 | Central labs — `LB*` variable convention (see §6) |
| `adlc` | 20,314 | 85 | 18 | Same labs — `LC*` variable convention (see §6) |
| `admh` | 110 | 46 | 18 | Medical history (all collected at Screening) |
| `adpc` | 643 | 50 | 12 | Cellular kinetics (PK) — BCMA/CD19 CAR-T cell counts + transgene copies |
| `adpp` | 228 | 36 | 12 | PK parameters (NCA: Cmax, Tmax, AUC, t½, Clast, Tlast per analyte) |
| `adpr` | 206 | 53 | 14 | Procedures (apheresis, bridging therapy, lymphodepletion) |
| `adqs` | 4,175 | 53 | 14 | Patient-reported outcomes (SF-36, EQ-5D-5L, PGA) |
| `adrs` | 19,030 | 55 | 14 | SLE disease activity items (SLEDAI-2K, BILAG-2004, SDI, ACR-2019) |
| `adrsas` | 2,215 | 37 | 12 | SLE response/remission analysis (DORIS, LLDAS, SRI-4, derived scores) |
| `advs` | 1,502 | 52 | 14 | Vital signs (SBP, DBP, HR, RR, Temp, SpO₂) |

**Two largest datasets** (`adlb`/`adlc`, ~40 MB / 20,314 rows each) are the paired
lab files; **`adrs`** (15 MB / 19,030 rows) is the SLE disease-activity item bank.

---

## 4. Exposure (ADEX, 84 rows, 12 subjects)

Each infused subject has 7 exposure records: lymphodepletion split across three
days × two agents, plus the CAR-T product.

| `EXTRT` | Records |
|---|---:|
| Day −5 / −4 / −3 Cyclophosphamide | 12 each |
| Day −5 / −4 / −3 Fludarabine | 12 each |
| CAR-T injection | 12 |

`EXDOSE` is bimodal by agent class: a cluster at **25** (n=30) and **250** (n=24)
for the fixed-dose chemo components, plus low single-digit/fractional values for
the weight-normalized CAR-T product (e.g. 0.435, 4.4, 5.8 …). Infusion duration
(ADSL `EXDUR`) ranges 3–73 min (median 9.5).

---

## 5. Cellular kinetics & PK (ADPC + ADPP, 12 subjects)

**ADPC — concentration-time (643 rows, 5 analytes):**

| `PARAMCD` | Analyte | n | AVAL range (min → max) |
|---|---|---:|---|
| `PKCARTC` | Transgene copy number (copies/µg gDNA) | 127 | 0 → 2.95×10⁵ |
| `BCMACART` | BCMA+ CAR-T cell number (cells/µL) | 129 | 0 → 2.52×10³ |
| `CD19CART` | CD19+ CAR-T cell number (cells/µL) | 129 | 0 → 2.53×10³ |
| `BCMACAR` | BCMA+ CAR-T, relative | 129 | 0 → 88.6 |
| `CD19CAR` | CD19+ CAR-T, relative | 129 | 0 → 90.0 |

All five analytes are **high-dynamic-range with floored-at-0 lows** — medians sit
near 0–30 while maxima reach 10³–10⁵ (right-skewed expansion/contraction
kinetics). Sampling relative day (`ADYM`) spans roughly **−28 to +337 days** (a
pre-infusion baseline through ~W48 follow-up).

**ADPP — NCA parameters (228 rows, 21 `PARAMCD`):** Cmax/Tmax/Clast/Tlast/AUC₀–₂₈d/
AUC₀–₈₄d/t½ computed per analyte (suffixes 1/2/3 = BCMA / CD19 / transgene). Scale
mirrors ADPC: transgene AUCs reach ~10⁶, cell-count Cmax in the hundreds–thousands.
Each parameter has n=12 (cell analytes) or n=8 (transgene-derived subset).

---

## 6. Laboratory data — the `adlb` / `adlc` pair

`adlb` and `adlc` are **the same 20,314 lab observations expressed under two
variable-naming conventions**: `adlb` uses the `LB*` prefix (`LBTESTCD`,
`LBORRES`, `LBSTRESU`, …), `adlc` uses `LC*` (`LCTESTCD`, …). Analysis values are
**identical** — a row-matched comparison gives mean |AVAL difference| = 0, and
both share all 18 subjects, 172 `PARAMCD` values, and identical category/unit
structure. Treat them as one lab source in two dialects, not two datasets.

**Lab panel composition (`PARCAT1`, rows, both files):**

| Category | Rows |
|---|---:|
| Chemistry | 5,128 |
| (blank) | 5,044 |
| Hematology | 3,399 |
| Antinuclear antibody profile | 1,998 |
| Urinalysis | 1,565 |
| Immunology | 1,182 |
| Coagulation | 1,044 |
| Urine protein-to-creatinine ratio | 369 |
| Complement (C3/C4) | 250 |
| CRP | 142 |
| 24-h urine protein | 123 |
| Other / Microbiology | 70 |

172 distinct analytes; highest-volume are hematology counts (erythrocytes,
hemoglobin, leukocytes, lymphocytes, neutrophils ~230 rows each). Numeric `AVAL`
present for ~16,700 rows (≈3,630 NA, where the result is categorical/qualitative).
`AVALC` is mostly blank with qualitative results (Negative/Positive, `+`…`++++`,
dipstick ranges) for the non-numeric tests.

---

## 7. Safety

**ADAE (483 events, 12 subjects).** All `SAFFL = Y`.

- **Toxicity grade (`AETOXGR`):** Grade 1 = 251 · Grade 2 = 145 · Grade 3 = 59 · Grade 4 = 28
- **Serious (`AESER`):** Y = 4 · N = 479
- **Top SOCs:** Investigations (182), Blood & lymphatic (83), Infections (76), Immune system (49)
- **Top preferred terms:** lymphocyte/neutrophil/WBC count decreased (50 each),
  hypogammaglobulinaemia (37), URTI (24); CRS appears 10×.
- Carries CAR-T–specific category flags: `AECRS`, `AEICANS`, `AEDLT`, `AESI`,
  plus causality-attribution columns (by CAR-T product / lymphodepletion / bridging /
  operations) and period-windowed max-toxicity flags (screening / apheresis /
  lymphodepletion / 28-day post-infusion).

**ADCE / ADCEAS — CRS & ICANS (8 subjects).** ADCE holds 9 episode records;
ADCEAS holds 53 derived CRS summary parameters. CRS max grade (`MXCRSTOX`) is
Grade 1 (7 subjects) / Grade 2 (1); time-to-first-CRS 3–9 days (median 4.5);
CRS duration 2–12 days (median 8). Tocilizumab/glucocorticoid treatment flags
present.

**Other safety domains:** ADVS (vitals — 6 parameters, ranges plausible: Temp
33–42 °C, SpO₂ 88–109%, HR 58–119), ADEG (ECG — QTcF median 381 ms, one
clinically-significant abnormal), ADCV (ECHO LVEF median 68%, range 55–79),
ADDV (29 protocol deviations across 10 subjects).

---

## 8. SLE disease activity, response & PRO

**ADRS (19,030 rows, 14 subjects)** — item-level SLE disease-activity bank,
299 `PARAMCD`. Instruments (`PARCAT1`): SLEDAI (9,146 rows), BILAG-2004 (8,078),
BILAGAS (711), SDI (655), ACR-2019 (360), SLEDAI flare (80). Results are
predominantly categorical (`AVALC`: Not Present 6,136 · N 4,460 · Absent 2,024 ·
graded Present scores). 2,725 rows are `DTYPE = DERIVED`.

**ADRSAS (2,215 rows, 12 subjects)** — derived SLE response/remission analysis,
52 `PARAMCD` incl. SLEDAI-2K & clinical SLEDAI-2K (+ CFB), DORIS remission,
LLDAS, SRI-4, OCS-dose criteria. Mostly Y/N flags (Y=1,066 · N=648) with
composite score strings.

**ADQS (4,175 rows, 14 subjects)** — patient-reported outcomes: SF-36 v1.0
(3,520 rows), EQ-5D-5L (560), Physician Global Assessment (95). 52 `PARAMCD`;
720 derived rows.

**Visit cadence (across efficacy domains):** Screening → Apheresis →
Lymphodepletion → CAR-T infusion → follow-up D4, D10, W1, W2, W4, W8, W12, W16,
W20, W24, W36, W48. Record counts taper over time as subjects reach their latest
follow-up (consistent with the 30–387-day cutoff spread).

---

## 9. Concomitant medications & history

- **ADCM (1,353 rows, 14 subjects):** 199 standardized med names, 129 classes.
  Glucocorticoids dominate (351 rows); also selective immunosuppressants,
  aminoquinolines (hydroxychloroquine), PPIs, IVIG. SLE-specific flag columns
  (OCS, anti-malarial, MMF, tacrolimus, methotrexate, etc.) plus tocilizumab/
  glucocorticoid flags for CRS management.
- **ADCMAS (329 rows, 12 subjects):** 34 con-med analysis parameters split
  `Prior and Concomitant Medications-SLE` (231) vs `Bridging therapy` (98).
  OCS dose (`OCSDOSE`) ranges 5–500 mg/day (median 10).
- **ADMH (110 rows, 18 subjects):** medical history, all collected at Screening.
- **ADPR (206 rows, 14 subjects):** procedures — apheresis (28), bridging
  therapy, and lymphodepletion across the visit schedule.

---

## 10. Cross-cutting notes for the vendor

1. **Blank `TRTA` category.** Several domains show an unlabeled actual-treatment
   group (e.g. ADCM 82 rows, ADLB/ADLC 578, ADRS 184). These are records for the
   6 enrolled-but-not-infused subjects (no actual treatment) and pre-infusion
   records — `TRTP` (planned) still resolves to a dose level. Expect `TRTA` ≠
   `TRTP` row counts wherever non-infused subjects contribute.
2. **One lab source, two conventions.** Use `adlb` *or* `adlc`, not both (§6).
3. **Units already standardized.** BDS domains carry both original (`*ORRES`/
   `*ORRESU`) and standardized (`*STRESC`/`*STRESN`/`*STRESU`) results; `AVAL`
   tracks the standardized numeric.
4. **High-dynamic-range PK.** ADPC/ADPP analytes span 0 → 10³–10⁵ and floor at 0;
   any visualization will need log handling and a BLQ/zero convention.
5. **Mostly-categorical efficacy.** ADRS and (partly) ADQS/ADRSAS store results
   as `AVALC` text/score-strings rather than continuous `AVAL`.
6. **Homogeneous demographics.** All 18 subjects are female, Asian, non-Hispanic
   — a property of this mock cohort, not a sampling target.
7. **Small n, escalation imbalance.** 12 infused subjects, ~70% in the 3.0×10⁵
   arm; per-arm record counts are correspondingly thin in the two lower arms.
8. **⚠ Residual product name in the data.** The investigational-product
   codename still appears verbatim in visible value fields of the delivered
   `.sas7bdat` files — `EXTRT` (`… injection`), `VISIT`/`AVISIT` (`… infusion`,
   in adeg/adlb/adlc/adpr/adrsas/advs), `DVSCAT` (addv), and one `adrsas`
   `PARAM`. The de-identification scrubbed identifiers and dates but not this
   string. This document does not reproduce the name; the source files do. If
   the package must carry **no** product name, these fields need a remediation
   pass before distribution (see below).

---

*Generated as a descriptive distribution profile of `mock_dataset_02/SourceData`
(21 ADaM datasets, study MOCK24201). For de-identification methods and validation
status see `validation_report.md`; for package layout see `README.md`.*
