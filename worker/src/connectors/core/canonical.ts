/**
 * Kanoniczne DTO produkowane przez konektory i zapisywane przez loadery
 * do tabel public.* (upsert idempotentny po kluczach naturalnych).
 */
export type LegalForm =
  | 'sp_zoo' | 'sa' | 'psa' | 'sp_j' | 'sp_k' | 'ska' | 'sp_p' | 'cooperative'
  | 'foundation' | 'association' | 'state_enterprise' | 'foreign_branch' | 'foreign_company' | 'other';

export type EntityStatus = 'active' | 'in_liquidation' | 'in_bankruptcy' | 'in_restructuring' | 'suspended' | 'deregistered';

export type RelationRole =
  | 'board_member' | 'board_president' | 'supervisory_board' | 'audit_committee' | 'proxy'
  | 'shareholder' | 'general_partner' | 'limited_partner' | 'liquidator' | 'receiver' | 'founder' | 'beneficial_owner';

export interface CanonicalAddress {
  voivodeship?: string | null; county?: string | null; municipality?: string | null; city?: string | null;
  postalCode?: string | null; street?: string | null; buildingNo?: string | null; unitNo?: string | null;
  terytVoiv?: string | null; country?: string | null;
}

export interface CanonicalEntity {
  krs?: string | null; nip?: string | null; regon?: string | null;
  registry?: 'krs_p' | 'krs_s' | 'foreign' | 'none';
  country?: string;
  name: string; legalForm: LegalForm; status: EntityStatus;
  /** Data otwarcia trwającej upadłości, likwidacji albo restrukturyzacji. */
  statusSince?: string | null;
  /** Złożone roczne sprawozdania finansowe (dział 3 odpisu). */
  filings?: { count: number; lastEnd: string | null; lastFiled: string | null; coveredTo: string | null };
  registeredAt?: string | null; deregisteredAt?: string | null;
  shareCapital?: number | null; shareCapitalPaid?: number | null; capitalCurrency?: string;
  address?: CanonicalAddress;
  email?: string | null; website?: string | null;
  pkd?: { version: '2007' | '2025'; code: string; isPrimary: boolean; name?: string | null }[];
  formerNames?: { name: string; validFrom?: string | null; validTo?: string | null }[];
}

export interface CanonicalPerson {
  firstName: string; secondNames?: string | null; lastName: string;
  /** pełny PESEL trafia tylko do HMAC w loaderze i nigdy nie jest zapisywany */
  pesel?: string | null; peselMasked?: string | null; citizenship?: string | null;
  /** HMAC PESEL policzony wcześniej (np. zdarzenia MSiG); zamiast pesel */
  peselHmac?: Buffer | null;
  /** API KRS maskuje dane osób fizycznych (np. 'K*******'); takich osób nie da się dopasować między spółkami */
  anonymized?: boolean;
}

export type HolderRef =
  | { person: CanonicalPerson }
  | { entity: { name: string; krs?: string | null; regon?: string | null; nip?: string | null; country?: string | null } };

export interface CanonicalRelationship {
  holder: HolderRef;
  role: RelationRole; functionTitle?: string | null;
  sharesCount?: number | null; sharesValue?: number | null;
  ownershipPct?: number | null; votingPct?: number | null; isSoleShareholder?: boolean;
  boControlType?: string | null; boDescription?: string | null;
  validFrom?: string | null; validTo?: string | null; sourceRef?: string | null;
}

/** Wynik konektora KRS dla jednego odpisu. */
export interface KrsExtract {
  entity: CanonicalEntity;
  representation: { bodyName: string | null; rule: string | null } | null;
  relationships: CanonicalRelationship[];
  lastEntry: { no: number | null; date: string | null; court: string | null; signature: string | null };
  asOf: string | null;
  warnings: string[];
}

export interface VatStatusExtract {
  nip: string; name: string | null; krs: string | null; regon: string | null;
  status: 'active' | 'exempt' | 'not_registered';
  asOfDate: string;
  registrationDate: string | null; removalDate: string | null; removalBasis: string | null; restorationDate: string | null;
  accounts: string[]; hasVirtualAccounts: boolean;
  mfRequestId: string | null;
}
