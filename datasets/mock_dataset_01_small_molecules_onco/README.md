# Mock Dataset 01

This folder is a vendor-facing mock exposure-response (ER) analysis package. It provides a sample ER workflow, mock/source-data references, and example outputs so a vendor can understand the expected inputs, analysis steps, and deliverable shape without using original study data.

## Folder Contents

- `SourceData/` - Links/placeholders for the mock ADaM-style SAS datasets used by the sample workflow: `adsl`, `adex`, `adae`, `adpc`, `adresp`, `adtr`, `adtte`, and `adeff`.
- `Models/` - Model/post-hoc reference input, including `sdtab1062`, used for exposure derivations such as ADC and payload AUC/Cave metrics.
- `Scripts/ER_mock_analysis.Rmd` - Sample R Markdown analysis script. It imports the mock ADaM tables and post-hoc model output, derives ER variables, and generates the example tables and figures.
- `Results/tables/` - Example CSV outputs from the ER analysis, including logistic regression summaries, Cox PH summaries, KM summaries, ILD analyses, and the combined ER analysis summary.
- `Results/figures/` - Example plots generated from the workflow, including ER exposure-response plots, swimmer plots, PK profile plots, KM plots for OS/PFS/DoR, and ILD incidence plots.

## What It Is About

The package demonstrates an oncology ER analysis workflow using mock data. The sample script covers exposure metrics such as `AUC1`, payload `AUCDXD1`, and Cave 0-to-event metrics, then relates them to efficacy and safety endpoints such as confirmed response, PFS, OS, duration of response, ILD, stomatitis, ocular events, and grade 3+ adverse events.

This package is intended for vendor testing, onboarding, and workflow validation. It should be treated as a mock/example deliverable only; the numerical results and plots are not intended for clinical interpretation.

## Notes for Running

Before rerunning `Scripts/ER_mock_analysis.Rmd`, confirm that the linked `.sas7bdat` files in `SourceData/` and the `sdtab1062` model output resolve correctly in the vendor environment. The script expects the input files and output folders to be available in the working directory structure used by the package.
