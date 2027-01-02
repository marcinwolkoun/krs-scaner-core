import { expect, it } from "vitest";
import { parseFinancialStatement } from "./parse.js";
import { summarize } from "./summarize.js";

// Fragmenty syntetyczne. MF https://www.gov.pl/web/kas/struktury-e-sprawozdan.
// CRWDE 13832/13833, 13831/13828, wariant (2). Test odczytu, bez deklaracji walidacji XSD.
for (const form of ["SKOK","MSKOK"]) {
  for (const unit of ["Z", "T"]) {
    it("czyta SF" + form + unit + " (2) bez stosowania wskaźników zwykłej spółki", () => {
      const code = "SF" + form + unit + " (2)";
      const st = parseFinancialStatement(`<Dokument><Naglowek><KodSprawozdania kodSystemowy="${code}" wersjaSchemy="1-0">Test</KodSprawozdania>
        <OkresOd>2025-01-01</OkresOd><OkresDo>2025-12-31</OkresDo></Naglowek>
        <WprowadzenieDoSprawozdaniaFinansowego><P_1><NazwaFirmy>Testowa Mgławica QZX</NazwaFirmy><KRS>0099999999</KRS></P_1></WprowadzenieDoSprawozdaniaFinansowego>
        <Bilans><Aktywa><KwotaA>12</KwotaA><KwotaB>0</KwotaB></Aktywa><Pasywa><KwotaA>12</KwotaA></Pasywa></Bilans>
        <RZiS><I><KwotaA>-2</KwotaA><KwotaB>4</KwotaB></I></RZiS>
        <Signature><Object>Pomijamy podpis</Object></Signature></Dokument>`);
      const scale = unit === "T" ? 1000 : 1;
      expect(st.companyName).toBe("Testowa Mgławica QZX");
      expect(st.krs).toBe("0099999999");
      expect(st.periodEnd).toBe("2025-12-31");
      expect(st.schemaFamily).toBe("bank");
      expect(st.lines.map(l => [l.current, l.prior])).toEqual([[12 * scale, 0], [12 * scale, null], [-2 * scale, 4 * scale]]);
      expect(summarize(st.lines, "current", st.layout).ebitda).toBeNull();
      expect(st.warnings.join(" ")).toContain("EBITDA");
      expect(JSON.stringify(st).includes("Pomijamy podpis")).toBe(false);
    });
  }
}
