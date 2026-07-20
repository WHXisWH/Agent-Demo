# MOCK24201 — CAR-T / SLE Phase 1 IA1 — Sample Analysis Breakdown

## Study Overview

**Drug / modality:** CAR-T cellular therapy (BCMA-targeting) in SLE  
**Study ID:** `MOCK24201`  
**Design:** Phase 1, Interim Analysis 1; 3 dose cohorts  
**Dose levels:** `1.0 x 10^5 CAR+T cells/kg` · `2.0 x 10^5 CAR+T cells/kg` · `3.0 x 10^5 CAR+T cells/kg`  
**Sites:** Site `01`, Site `02`  
**Subpopulations:** LN (lupus nephritis, `LNPFL == "Y"`) vs Non-Renal  
**Population filter:** FAS and PK-evaluable (`FASFL == "Y"`, `PKCSFL == "Y"`), N=18  
**Visit schedule:** Screening → Apheresis → Baseline → Lymphodepletion → CAR-T infusion → D4, W1, D10, W2, W4, W8, W12, W16, W20, W24, W36, W48

---

## Core 1 — Understanding Data

*Source inventory, dataset role mapping, derived dataset construction.*

### Raw ADaM inputs

| Dataset | Content |
|---|---|
| `adsl` | Subject-level baseline demographics and population flags |
| `adpc` | CK longitudinal measurements (CAR-T expansion analytes per visit) |
| `adpp` | NCA parameters per subject |
| `adlb` | Lab tests (disease biomarkers, B cell subsets, plasma cells) |
| `adrs` / `adrsas` | Disease response assessments (SLEDAI, DORIS) |
| `adae` | Adverse events |
| `adceas` | Clinical event derived summary (CRS grade) |
| `adex` / `addv` / `adis` | Exposure, protocol deviations, ADA (referenced, not used in main analysis) |

### Derived datasets produced

**`mock_ph1ia1_des.csv`** — one row per subject

| Variable block | Content |
|---|---|
| Baseline demographics | Age, sex, weight, height, BMI, dose date, phase, cohort (`TRT01AN` 1/2/3), actual dose (cells), subpopulation (`SUBPOP`: 1=LN, 2=Non-Renal) |
| CK NCA — CAR gene copy (`_PC`) | AUC0-28d (`AUC0283`), AUC0-84d (`AUC0843`), Cmax (`CMAX3`), Tmax (`TMAX3`), Clast (`CLST3`), Tlast (`TLST3`), T½ (`LAMZHL3`) |
| CK NCA — BCMA+ cell count (`_PN`) | AUC0-28d (`AUC0281`), AUC0-84d (`AUC0841`), Cmax (`CMAX1`), Tmax (`TMAX1`), Clast (`CLST1`), Tlast (`TLST1`), T½ (`LAMZHL1`) |
| Efficacy | DORIS at W12 (0/1/999=non-evaluable; `PARAMCD == "DORIS"`, `AVISIT == "W12"`), DORIS at any visit (0/1), visit number of first DORIS response (999 for non-responders) |
| Safety flags (binary 0/1) | Grade 3+ AE, Grade 4 AE, Grade 3+ TRAE, Grade 4 TRAE, CRS any (`PARAMCD == "MXCRSTOX"`), any infection (`AESOC == "Infections and infestations"`), Grade 3+ infection |

**`mock_ph1ia1_ckpd.csv`** — longitudinal, one row per subject × visit

Spine of 17 visits per subject (VISITNUM 1–17), with the following analytes joined in from `adpc` and `adlb`:

| Analyte | PARAMCD | Units | Source |
|---|---|---|---|
| CAR gene copy | `PKCARTC` | copies/µg DNA | `adpc` |
| BCMA+ CAR-T cells | `BCMACART` | cells/µL | `adpc` |
| CD19+ CAR-T cells | `CD19CART` | cells/µL | `adpc` |
| SLEDAI-2K total score | `SLED0168` | score | `adrs` |
| Anti-dsDNA antibody | `L02S90U1` | IU/mL | `adlb` |
| 24hr proteinuria | `L05187U1` | g/day | `adlb` |
| Naive B cell (absolute) | `L04T05U1` | cells/µL | `adlb` |
| Memory B cell (absolute) | `L04T03U1` | cells/µL | `adlb` |
| Naive B cell (relative) | `L04T06U1` | % | `adlb` |
| Memory B cell (relative) | `L04T04U1` | % | `adlb` |
| CD19+ B cell (absolute) | `L04408U1` | cells/µL | `adlb` |

**`mock_ph1ia1_ckpd_v2.csv`** — extends the above

Appends plasma cell count (`L35`; CD20-CD38+, Abs, 10^6/L from `adlb`) and a derived baseline plasma cell count column.

### Derived exposure grouping

At read-in for analysis, AUC0-28d of CAR gene copy (`AUC0283`) is median-split into `CKEXPOSURE2` (Low / High) and appended to the longitudinal dataset for stratified PD plots.

---

## Core 2 — Individual PK/PD Review

*Individual and pooled CK/PD profiles; within-subject multi-analyte overlays.*

### Pooled CK time profiles

Individual subject lines + geometric mean ± GeoSD, stratified by dose level (color) and subpopulation (linetype). Restricted to Baseline–W12 (VISITNUM 3–12). Both linear and log y-axis versions produced.

| Analyte | PARAMCD | Units | LLOQ | Variants |
|---|---|---|---|---|
| CAR gene copy | `PKCARTC` | copies/µg DNA | 50 | Full range (BL–W12) + zoomed BL–W4 |
| BCMA+ CAR-T cells | `BCMACART` | cells/µL | 1.5 | Full range |
| CD19+ CAR-T cells | `CD19CART` | cells/µL | 1.7 | Full range |

### Individual subject dual-axis profiles

One panel per subject, faceted 4 per row with dose-colored strip headers. X-axis is nominal day (VISITNUM mapped to calendar days from infusion day). Both log and linear y-axis versions produced. Two analytes overlaid per plot using distinct point shapes (◎ / ★) and line types (solid / dashed).

| Plot | Primary y-axis | Secondary y-axis (scale factor) | Scientific question |
|---|---|---|---|
| CK vs dsDNA | CAR gene copy (`PKCARTC`, copies/µg DNA) | Anti-dsDNA Ab (`L02S90U1`, IU/mL, ×600) | Does CAR-T expansion track autoantibody depletion? |
| CK vs plasma cells | CAR gene copy (`PKCARTC`, copies/µg DNA) | Plasma cell count (`L35`, cells/µL, ×1500) | Does CAR-T expansion track plasma cell depletion? |
| dsDNA vs plasma cells | Anti-dsDNA Ab (`L02S90U1`, IU/mL) | Plasma cell count (`L35`, cells/µL, ×25) | Do autoantibody and plasma cell kinetics co-vary? |

---

## Core 3 — Exposure Metrics

*NCA-derived CK exposure metrics; cross-study comparison.*

### CK NCA metrics (per subject, from `adpp`)

| Metric | CAR gene copy (`_PC`) | BCMA+ cell count (`_PN`) |
|---|---|---|
| AUC0-28d | `AUC0283`; day·copies/µg DNA | `AUC0281`; day·cells/µL |
| AUC0-84d | `AUC0843`; day·copies/µg DNA | `AUC0841`; day·cells/µL |
| Cmax | `CMAX3`; copies/µg DNA | `CMAX1`; cells/µL |
| Tmax | `TMAX3`; days | `TMAX1`; days |
| Clast | `CLST3`; copies/µg DNA | `CLST1`; cells/µL |
| Tlast | `TLST3`; days | `TLST1`; days |
| T½ | `LAMZHL3`; days | `LAMZHL1`; days |

### Cross-study CK metric comparison

Boxplots of all NCA metrics above, by dose level × study (6-group: Ph1 / IIT × 3 dose levels), combining the `MOCK24201` Ph1 cohort with a separately-sourced IIT cohort. Shows consistency of CAR-T exposure across the two studies.

### Inter-analyte correlations

Log-log scatter plots with `lm` regression line, equation, and adjusted R², confirming concordance between measurement modalities:

- BCMA+ cells (`BCMACART`) vs CAR gene copy (`PKCARTC`)
- CD19+ cells (`CD19CART`) vs CAR gene copy (`PKCARTC`)
- BCMA+ cells (`BCMACART`) vs CD19+ cells (`CD19CART`)

---

## Core 4 — Exposure-Response Exploration

*PD biomarker longitudinal profiles; efficacy and safety landmark boxplots.*

### PD biomarker time courses

Each biomarker plotted longitudinally **twice**: stratified by dose level, and stratified by AUC0-28d median split (Low / High, `CKEXPOSURE2`). Individual subject lines overlaid with geometric mean ± GeoSD, or arithmetic mean ± SD for analytes with frequent zero values.

| Biomarker | PARAMCD | Scale | Notes |
|---|---|---|---|
| Anti-dsDNA Ab | `L02S90U1` | Absolute (IU/mL) | GeoMean ± GeoSD |
| Anti-dsDNA Ab | `L02S90U1` | % change from baseline | Shifted +100 before log transform |
| 24hr proteinuria | `L05187U1` | Absolute (g/d) | Restricted to BL >0.5 g/24h (`BASE > 0.5`) |
| 24hr proteinuria | `L05187U1` | % change from baseline | Same restriction; shifted +100 |
| Naive B cell | `L04T05U1` | Absolute count (cells/µL) | Arithmetic mean (frequent zeros) |
| Memory B cell | `L04T03U1` | Absolute count (cells/µL) | Arithmetic mean |
| Naive B cell | `L04T06U1` | Relative % | Arithmetic mean |
| Memory B cell | `L04T04U1` | Relative % | Arithmetic mean |
| CD19+ B cell | `L04408U1` | Absolute count (cells/µL) | Individual lines only |
| CD19+ B cell | `L04408U1` | Absolute change from baseline | Individual lines only |
| CD19+ B cell | `L04408U1` | % change from baseline | Individual lines only |

### Efficacy landmark boxplots

Exposure metric (y) vs binary/categorical efficacy endpoint (x). Individual data points colored by dose, shaped by subpopulation; n annotated on all panels.

**DORIS at 3 months** (`PARAMCD == "DORIS"`, AVISIT W12; non-evaluable excluded):

| Exposure | Details |
|---|---|
| AUC0-28d (`AUC0283`) | Overall (No vs Yes) with n and t-test p-value; stratified by subpop (4-group) |
| AUC0-84d (`AUC0843`) | Overall only |
| Cmax (`CMAX3`) | Overall only |
| T½ (`LAMZHL3`) | Overall only |

**DORIS at any visit** (n=12):

| Exposure | Details |
|---|---|
| AUC0-28d (`AUC0283`) | Overall with n and t-test p-value; stratified by subpop (4-group) |

**Time to DORIS response** (among responders only):
- AUC0-28d (`AUC0283`): Before W12 vs After W12, with n and t-test p-value

### Safety landmark boxplots

**Grade 4 TRAE:**
- AUC0-28d and Cmax (`CMAX3`) (No vs Yes)
- Stacked proportion bar by actual dose group (below vs above 18M cells)

**CRS (any)** (`PARAMCD == "MXCRSTOX"`):
- AUC0-28d and Cmax (`CMAX3`) (No vs Yes)
- CRS grade (No vs Grade 1/2) — with n and t-test p-value
- CRS grade by subpopulation (4-group) — Cmax

**Infection (any)** (`AESOC == "Infections and infestations"`):
- AUC0-28d and Cmax (No vs Yes)

**Grade 3+ infection** (`AAETOXGR %in% c("Grade 3", "Grade 4")` + infection SOC):
- AUC0-28d — with n and t-test p-value; by subpop (4-group)
- Cmax (`CMAX3`)

---

## Core 5 — Statistical Modeling

*Logistic exposure-response models for binary efficacy and safety endpoints.*

### Standard ER figure format

3-panel layout per model:
1. **Top:** Observed response rate by exposure quantile (2 quantiles, median-binned; exact binomial 95% CI; n/N and % labels annotated)
2. **Middle:** `glm(family = binomial)` smooth curve fitted to individual data (jittered)
3. **Bottom:** Exposure distribution by dose level (boxplot, colored by cohort 1/2/3)

### Univariate logistic models

| Endpoint | Exposure metrics modeled |
|---|---|
| CRS (binary) | AUC0-28d (`AUC0283`), Cmax (`CMAX3`), actual dose (cells) |
| Grade 4 TRAE | AUC0-28d (`AUC0283`), Cmax (`CMAX3`), actual dose (cells) |
| Infection (any) | AUC0-28d (`AUC0283`), actual dose |
| Grade 3+ infection | AUC0-28d (`AUC0283`), actual dose |

### Multivariate logistic models — `glm(Res ~ exposure + Subpop)`

Separate prediction curves with 95% CI ribbons for LN (`LNPFL == "Y"`) and Non-Renal. Exposure p-value and Subpop p-value both annotated on plot.

| Endpoint | Exposure covariate |
|---|---|
| CRS | Cmax (`CMAX3`) |
| Grade 4 TRAE | AUC0-28d (`AUC0283`) |
| Grade 3+ infection | AUC0-28d (`AUC0283`) |
