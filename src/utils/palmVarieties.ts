export interface PalmVarietyGroup {
  producer: string;
  varieties: string[];
}

/**
 * Daftar varietas benih unggul kelapa sawit (DxP) resmi yang terdaftar di
 * Kementerian Pertanian / Direktorat Jenderal Perkebunan (Ditjenbun) RI
 * dan masih diproduksi oleh produsen sumber benih resmi.
 */
export const PALM_VARIETY_GROUPS: PalmVarietyGroup[] = [
  {
    producer: 'PPKS Medan (Pusat Penelitian Kelapa Sawit)',
    varieties: [
      'DxP PPKS 540',
      'DxP PPKS 540 NG (Tahan Ganoderma)',
      'DxP PPKS 239',
      'DxP PPKS 718',
      'DxP Simalungun',
      'DxP Yangambi',
      'DxP La Me',
      'DxP Avros',
      'DxP Bah Jambi',
      'DxP Marihat',
      'DxP Dolok Sinumba',
      'DxP Sungai Pancur 1 (Dumpy)',
      'DxP Sungai Pancur 2',
      'DxP Langkat',
    ],
  },
  {
    producer: 'PT Socfin Indonesia (Socfindo)',
    varieties: [
      'DxP Socfindo (La Me)',
      'DxP Socfindo (Yangambi)',
      'DxP Socfindo Moderat Tahan Ganoderma (MTG)',
      'DxP Socfindo Agrifort',
    ],
  },
  {
    producer: 'PT PP London Sumatra Indonesia Tbk (Lonsum)',
    varieties: [
      'DxP Lonsum Bah Lias 1',
      'DxP Lonsum Bah Lias 2',
      'DxP Lonsum Bah Lias 3',
      'DxP Lonsum Bah Lias 4',
    ],
  },
  {
    producer: 'Asian Agri (OPRS Topaz)',
    varieties: [
      'DxP Topaz 1',
      'DxP Topaz 2',
      'DxP Topaz 3',
      'DxP Topaz 4',
    ],
  },
  {
    producer: 'PT Binasawit Makmur / Sampoerna Agro (Sriwijaya)',
    varieties: [
      'DxP Sriwijaya 1',
      'DxP Sriwijaya 2',
      'DxP Sriwijaya 3',
      'DxP Sriwijaya 4',
      'DxP Sriwijaya 5',
      'DxP Sriwijaya 6',
      'DxP Sriwijaya Semiklon',
    ],
  },
  {
    producer: 'PT Dami Mas Sejahtera (Sinar Mas)',
    varieties: [
      'DxP Dami Mas (Reguler)',
      'DxP Dami Mas IGR (Tahan Ganoderma)',
    ],
  },
  {
    producer: 'PT ASD-Bakrie Oil Palm Seed Indonesia',
    varieties: [
      'DxP ASD-Bakrie (Themba)',
      'DxP ASD-Bakrie (Spring)',
      'DxP ASD-Bakrie (Deli x Ghana)',
      'DxP ASD-Bakrie (Deli x Nigeria)',
    ],
  },
  {
    producer: 'PT Musim Mas',
    varieties: [
      'DxP Musim Mas GS1',
      'DxP Musim Mas GS2',
      'DxP Musim Mas GS3',
      'DxP Musim Mas GS4',
    ],
  },
  {
    producer: 'PT Tania Selatan (Wilmar Group)',
    varieties: [
      'DxP Tania Selatan (TS 1)',
      'DxP Tania Selatan (TS 2)',
      'DxP Tania Selatan (TS 3)',
    ],
  },
  {
    producer: 'PT Gunung Sejahtera Ibu Pertiwi (Astra Agro Lestari)',
    varieties: [
      'DxP AAL Permata',
      'DxP AAL Pertiwi',
      'DxP AAL Nirmala',
      'DxP AAL Lestari',
    ],
  },
  {
    producer: 'PT Bakti Tani Nusantara (BTN)',
    varieties: [
      'DxP BTN (Avros)',
      'DxP BTN (La Me)',
      'DxP BTN (Yangambi)',
    ],
  },
  {
    producer: 'PT Sarana Inti Pratama (SAIN / Salim Ivomas)',
    varieties: [
      'DxP SAIN 1',
      'DxP SAIN 2',
      'DxP SAIN 3',
    ],
  },
  {
    producer: 'PT Sasaran Ehsan Mekarsari',
    varieties: [
      'DxP Mekarsari 1',
      'DxP Mekarsari 2',
    ],
  },
  {
    producer: 'PT Tunggal Yunus Estate',
    varieties: [
      'DxP Tunggal Yunus 1',
      'DxP Tunggal Yunus 2',
    ],
  },
  {
    producer: 'PT Panca Surya Agrindo (PSA)',
    varieties: [
      'DxP PSA 1',
      'DxP PSA 2',
    ],
  },
  {
    producer: 'Lainnya (Umum)',
    varieties: ['Tenera DxP'],
  },
];

export const ALL_PALM_VARIETIES: string[] = PALM_VARIETY_GROUPS.flatMap(
  (group) => group.varieties
);
