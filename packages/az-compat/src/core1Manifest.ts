export type AzCore1AssetRole =
  | 'plugin'
  | 'skill'
  | 'review_agent'
  | 'reference'
  | 'builder'
  | 'auditor'
  | 'gate_registry'
  | 'validator'
  | 'evaluation'

export type AzCore1Asset = {
  path: string
  sha256: string
  role: AzCore1AssetRole
}

const asset = (
  path: string,
  sha256: string,
  role: AzCore1AssetRole,
): AzCore1Asset => ({ path, sha256, role })

export const azCore1Manifest = {
  schema_version: 1,
  revision: '640d39c2273660e7f5ffc07225c47f7942419da0',
  entrypoint: {
    function_name: 'er_initialize_understanding_data',
    owner: 'builder' as const,
  },
  assets: [
    asset('.claude-plugin/plugin.json', '50b5afec9ed1e7e3edc259918f776bd68a5637eb968425ca0e536565e91c749b', 'plugin'),
    asset('SKILL.md', '2f1d9c82350986f563f66013357b13d50acac3a030380430e8135d02f8507fee', 'skill'),
    asset('skills/er-understanding-data/SKILL.md', '9ac2b58b18965b6edcfa667634eec10249ffa25d343074a2b132c59650423c85', 'skill'),
    asset('skills/er-understanding-data/agents/review.yaml', 'b3c0642c6027fa9a5dd00c86034c798f747328f019341a013c3ed66a810fc460', 'review_agent'),
    asset('skills/er-understanding-data/references/study-paths-contract.md', 'dd3227ac1d96be4e7fb1592770e38f7ba26ed20e770a26e4136ef933ca2e92a1', 'reference'),
    asset('skills/er-understanding-data/references/adapter-contract.md', 'd9fcb2c7970242c5e1e4b45cbcf7bb96d939bda2a71313903ad14ba48a00f354', 'reference'),
    asset('skills/er-understanding-data/references/data-quality-checks.md', '3a071d0ea9bf2dc3b6e1645066b1e71cd3c25014666790c7fb664684a5d9ef17', 'reference'),
    asset('skills/er-understanding-data/references/core-function.md', '33a43354074f9a475bb768d4aba695d35e4f76d6147daa2599ae64ef80e282a6', 'reference'),
    asset('references/er-core-workflow-contract.md', '2e5fd0cb15febcf3051f66fd14e0cdbca8bc8247aabb808ea94a89a443f1645e', 'reference'),
    asset('references/core-io-and-review-gates.md', '9c4b7c0aafac97486a8ad952da3a9a921afc4518d428021e3aef3e31e2db86b5', 'reference'),
    asset('references/chunk-structure.md', '6f16f811227473ad0f7785256559340117ed9772125914aa9e65e4ea57e666e4', 'reference'),
    asset('references/clinical-data-qc-router.md', 'e023b17d055e8503510c64ac439cd44cabe4963fb6ccfe018a58c6c3d7acce2f', 'reference'),
    asset('skills/er-understanding-data/scripts/er_understanding_data_helpers.R', '91873fd7ade0437eedc74d10ffe32454f843c1c2496c1cde5e4af05b890ca1a4', 'builder'),
    asset('skills/er-understanding-data/scripts/er_data_quality_checks.R', '4852da4b260dd46bcbd5164662cd18ec9a01b3914938bd00d6d7d888fcf6180d', 'validator'),
    asset('scripts/er_core_workflow_helpers.R', '6bcc2a7b99b61e80b27175bf32184bdae115af59b34ddbd6e4baebfd9215ed57', 'builder'),
    asset('scripts/er_data_auditor_helpers.R', '687997b58f7c62813d6782a9b319223ee0df00bf147900e14b70fe6c1df48a3c', 'auditor'),
    asset('scripts/shared/50_artifact_registry.R', '1257747a3e9b5da15996d1c984450889353be87677df7a7f723be4b890b749aa', 'validator'),
    asset('docs/interaction_gate_registry.csv', 'd02b9867e7e6b712f4e9e795dfcf3c71c043ab5d680e449609b8eb060cd7aab9', 'gate_registry'),
    asset('skills/er-understanding-data/evals/core1_understanding.yaml', '1b6d966c893a86d1c1e90cffb5491e4840d971e776f55888cf43fd450e08e9a4', 'evaluation'),
    asset('skills/er-understanding-data/evals/run_core1_evals.R', 'a4e23a05651e725e3a64cc4a8cb92c3caf2094ec46357b379f37b230cea537fd', 'evaluation'),
    asset('skills/er-understanding-data/scripts/modules/00_loader_and_orchestrator.R', '2d574581a56a1bae8cf4034fb26b34005ec02f6a6954c870bab5eda3526123a6', 'builder'),
    asset('skills/er-understanding-data/scripts/modules/20_study_paths.R', 'de204cf5fa6f54e48d3489fd5c46b74975884c321762216c6822cc72851fe255', 'builder'),
    asset('skills/er-understanding-data/scripts/modules/30_inventory_intermediates_readiness.R', '2879e635f1e56263ff51574565d99d7f9072c6ebad5bfcbcf5b632c4e04c7a13', 'builder'),
    asset('skills/er-understanding-data/scripts/modules/50_rmd_chunks.R', 'c74e3a52e37735bafcb0481b8f60043d4f63f16b2e6d077fa9d38d6e56ba494c', 'builder'),
    asset('skills/er-understanding-data/scripts/dq_modules/00_schema_thresholds_scope.R', '51e77f2355597658b78877e43c11cd99aaef1edad9de29460317fdce8fdf75a9', 'validator'),
    asset('skills/er-understanding-data/scripts/dq_modules/10_pk_hard_checks.R', '8183a1bcdf3be96357febb1b770dd57b87572838163128a43a3566c614cd9f18', 'validator'),
    asset('skills/er-understanding-data/scripts/dq_modules/20_deprecated_profile_checks.R', '7d9a55e2951a15c93dccf0b494240fb534ccf5994b39ee2d675c85f1b8d5d6dd', 'validator'),
    asset('skills/er-understanding-data/scripts/dq_modules/30_registry_driver.R', '25ef2043c8f5631f3f0d906279ca7a5fd5e4e9e6c33b6bcf4d30b3dabd9e8a08', 'validator'),
    asset('skills/er-understanding-data/scripts/dq_modules/40_gates.R', '237ace660525ed62ecbf2456aa95dbe9f5b4a60cb8175b3370aa9cbb0b16bcc9', 'validator'),
    asset('skills/er-understanding-data/scripts/dq_modules/50_general_qc.R', 'e63a61e597c26e974c96d5a41d3d567daec4715bacf8b4ac37d30d18a09253a3', 'validator'),
    asset('skills/er-understanding-data/scripts/dq_modules/60_resolution.R', 'b18d8482f690ba508b88ff27d1d0e80b599b562e58c94cdabdb84c9ff65b06fb', 'validator'),
    asset('skills/er-understanding-data/evals/snapshots/test_datasets_01_core1/analysis_readiness_flags.csv', '5aefc35fbdbe0ecbd87958b75c0447a6d53f1ee1d9589bb4c6797698ce80ca19', 'evaluation'),
    asset('skills/er-understanding-data/evals/snapshots/test_datasets_01_core1/analyte_inventory.csv', '9d8f8e28a53e22d9b7e0fa5fc47794027f8bb91d0c4873548c07da154aa113a8', 'evaluation'),
    asset('skills/er-understanding-data/evals/snapshots/test_datasets_01_core1/data_quality_findings.csv', '45fabe3fd0137dd95c9ddda6966506cdae93affc42cbbc97b9da821091c3ac1e', 'evaluation'),
    asset('skills/er-understanding-data/evals/snapshots/test_datasets_01_core1/dataset_inventory.csv', '61710535b43158a0c8b26bad56bfaa1b82cf27778a6a6ca6dccf26374544a4b8', 'evaluation'),
    asset('skills/er-understanding-data/evals/snapshots/test_datasets_01_core1/dose_normalization_gate.csv', '9f5be2bb07e9e286fa5f547bde8ee2302f6502774ea4e90e23ac07e540f8af78', 'evaluation'),
    asset('skills/er-understanding-data/evals/snapshots/test_datasets_01_core1/selected_source_datasets.csv', '61710535b43158a0c8b26bad56bfaa1b82cf27778a6a6ca6dccf26374544a4b8', 'evaluation'),
  ] as readonly AzCore1Asset[],
  gates: [
    { gate_id: 'CORE1_POP_DENOM', owner: 'CP_statistics', blocking_scope: 'Core 2-5 handoff' },
    { gate_id: 'CORE1_ANALYTE_SCOPE', owner: 'CP_pharmacometrics', blocking_scope: 'Core 2-3 governed output' },
    { gate_id: 'CORE1_ENDPOINT_SOURCE', owner: 'CP_statistics_medical', blocking_scope: 'Core 4-5 formal use' },
    { gate_id: 'CORE1_DOSE_NORMALIZATION', owner: 'CP_pharmacometrics', blocking_scope: 'dose-normalized output' },
  ],
  required_artifacts: [
    'config/er_workflow_spec.yaml',
    'config/study_paths.yaml',
    'analysis/er_core_workflow.Rmd',
    'intermediate/01_understanding_data/dataset_inventory.csv',
    'intermediate/01_understanding_data/selected_source_datasets.csv',
    'intermediate/01_understanding_data/subject_index.csv',
    'intermediate/01_understanding_data/dose_records.csv',
    'intermediate/01_understanding_data/pk_concentration_records.csv',
    'intermediate/01_understanding_data/response_records.csv',
    'intermediate/01_understanding_data/safety_events.csv',
    'intermediate/01_understanding_data/tte_records.csv',
    'intermediate/01_understanding_data/analyte_inventory.csv',
    'intermediate/01_understanding_data/analysis_readiness_flags.csv',
    'intermediate/01_understanding_data/data_quality_findings.csv',
    'intermediate/01_understanding_data/dose_normalization_gate.csv',
    'intermediate/01_understanding_data/core1_review_findings.csv',
    'intermediate/audit/data_quality_audit_events.csv',
    'outputs/manifest.json',
  ],
  r_packages: {
    required: [
      'tidyverse', 'haven', 'binom', 'patchwork', 'ggh4x', 'survival',
      'survminer', 'flextable', 'officer', 'table1', 'ggpubr', 'broom',
    ],
    optional: ['PKNCA', 'azcolors', 'ggpmisc', 'jsonvalidate'],
  },
} as const
