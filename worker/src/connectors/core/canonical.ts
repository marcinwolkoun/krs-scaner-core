/**
 * Kanoniczne DTO produkowane przez konektory i zapisywane przez warstwę
 * "loaders" do tabel public.* (upsert idempotentny po kluczach naturalnych).
 */
export interface CanonicalEntity {
  krs?: string; nip?: string; regon?: string;
  name: string; legalForm: string; status: string;
  registeredAt?: string; deregisteredAt?: string;
  shareCapital?: number; address?: {
    voivodeship?: string; county?: string; municipality?: string; city?: string;
    postalCode?: string; street?: string; buildingNo?: string; unitNo?: string; terytVoiv?: string;
  };
  pkd?: { version: '2007' | '2025'; code: string; isPrimary: boolean }[];
  formerNames?: { name: string; validFrom?: string; validTo?: string }[];
}

export interface CanonicalPerson {
  firstName: string; secondNames?: string; lastName: string;
  /** pełny PESEL trafia tylko do HMAC w loaderze i nigdy nie jest zapisywany */
  pesel?: string; peselMasked?: string; citizenship?: string;
}

export interface CanonicalRelationship {
  target: { krs?: string; nip?: string };
  holder: { person: CanonicalPerson } | { entity: CanonicalEntity };
  role: string; functionTitle?: string;
  sharesCount?: number; sharesValue?: number; ownershipPct?: number; votingPct?: number;
  validFrom?: string; validTo?: string; sourceRef?: string;
}

export interface CanonicalFinancialStatement {
  krs: string; periodStart: string; periodEnd: string;
  schemaCode: string; schemaVersion: string; schemaFamily: string;
  plVariant?: 'comparative' | 'calculation'; cfMethod?: 'indirect' | 'direct';
  amountsUnit: 1 | 1000; isConsolidated: boolean; isCorrection: boolean;
  /** pozycje po mapowaniu XSD -> fs_position.code; wartości już w PLN */
  lines: { position: string; current: number | null; prior: number | null }[];
  warnings: string[];
}
