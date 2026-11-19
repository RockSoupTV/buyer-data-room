// NDA text. Brian (admin) can add new versions in the app; each job points at one version.
// Placeholders are filled per job and per buyer when the buyer reads it, and the exact
// rendered text is stored with the acceptance record.
import crypto from 'node:crypto';

export const sha256 = (s) => crypto.createHash('sha256').update(s, 'utf8').digest('hex');

export const DEFAULT_NDA_LABEL = 'DRAFT v0.1 (pending attorney review)';

// Seeded from the "DRAFT Buyer NDA for Data Room" doc (Nov 19, 2026), with the drafted
// defaults filled in: two-year term, Broward County venue, no-contact clause included.
export const DEFAULT_NDA_BODY = `DRAFT - PENDING ATTORNEY REVIEW

CONFIDENTIALITY AND NON-DISCLOSURE AGREEMENT

This Confidentiality and Non-Disclosure Agreement (the "Agreement") is entered into as of the date of electronic acceptance shown in the Acceptance Record (the "Effective Date") between {{DISCLOSING_PARTY}}, a {{DISCLOSING_STATE}} limited liability company (the "Disclosing Party"), and {{RECIPIENT_NAME}}, individually and on behalf of {{RECIPIENT_COMPANY}} (together, the "Recipient"), whose email address is {{RECIPIENT_EMAIL}}.

1. Purpose. The Disclosing Party is willing to make certain information available to the Recipient solely so that the Recipient may evaluate a possible transaction relating to {{PROJECT_NAME}} (the "Purpose"). The Recipient will use Confidential Information only for the Purpose.

2. Confidential Information. "Confidential Information" means all information, in any form, that the Disclosing Party or its representatives make available to the Recipient in connection with the Purpose, including all documents, files, plans, drawings, financial information, studies, reports, and other materials in the data room, any notes or analyses the Recipient prepares that contain or reflect such information, and the fact that discussions about a possible transaction are taking place. Confidential Information does not include information that the Recipient can show (a) is or becomes generally available to the public other than through a breach of this Agreement; (b) was lawfully known to the Recipient before disclosure without a duty of confidentiality; (c) is lawfully received from a third party without a duty of confidentiality; or (d) is independently developed by the Recipient without use of the Confidential Information.

3. Obligations of the Recipient. The Recipient will (a) keep the Confidential Information strictly confidential; (b) not disclose it to anyone except its directors, officers, employees, lenders, attorneys, accountants and advisors who need to know it for the Purpose and who are bound by confidentiality obligations at least as protective as this Agreement ("Representatives"); (c) use at least reasonable care to protect it; and (d) be responsible for any breach of this Agreement by its Representatives.

4. Data Room Access. Access to the data room is personal to the Recipient and to the email address above. The Recipient will not share access codes or links, will not attempt to bypass any access control, and will not download, copy, print, photograph, screen-capture or otherwise reproduce materials except as the data room expressly permits. The Recipient acknowledges that materials may be watermarked and that access to and activity in the data room are logged, including identity, time, IP address and documents viewed, and consents to that logging. The Disclosing Party may suspend or end access at any time.

5. Compelled Disclosure. If the Recipient is required by law, regulation or legal process to disclose any Confidential Information, the Recipient will, where legally permitted, give the Disclosing Party prompt written notice so it may seek a protective order, and will disclose only the portion legally required.

6. No Representations; No Obligation. Confidential Information is provided "as is". The Disclosing Party makes no representation or warranty as to its accuracy or completeness, and will have no liability arising from its use, except as set out in a definitive written agreement. Neither party is obligated to enter into any transaction unless and until a definitive written agreement is signed.

7. No Contact; Non-Circumvention. For two (2) years from the Effective Date, the Recipient will not, without the Disclosing Party's prior written consent, contact any owner, tenant, lender, government body, partner or other party connected with {{PROJECT_NAME}} regarding the Purpose, and will not use Confidential Information to pursue the transaction or the property other than through the Disclosing Party.

8. Return or Destruction. On the Disclosing Party's request, the Recipient will promptly return or destroy all Confidential Information in its possession, and confirm this in writing, except copies that must be kept by law or under bona fide document retention policies, which remain subject to this Agreement.

9. Term. The Recipient's obligations under this Agreement continue for two (2) years from the Effective Date.

10. Remedies. The Recipient agrees that a breach of this Agreement may cause irreparable harm for which money damages would not be an adequate remedy, and that the Disclosing Party may seek injunctive relief in addition to any other remedy available at law or in equity.

11. Governing Law and Venue. This Agreement is governed by the laws of the State of Florida, without regard to its conflict of laws rules. The parties submit to the exclusive jurisdiction of the state and federal courts located in Broward County, Florida.

12. Electronic Acceptance. The Recipient agrees that this Agreement may be accepted electronically, and that typing its full name and clicking "I agree" is its electronic signature with the same effect as a handwritten signature, under the federal Electronic Signatures in Global and National Commerce Act (15 U.S.C. 7001 et seq.) and the Florida Uniform Electronic Transaction Act (section 668.50, Florida Statutes). The Recipient consents to receive this Agreement and related notices electronically. The Acceptance Record is kept by the Disclosing Party as evidence of acceptance, and the Recipient may request a copy.

13. General. This Agreement is the entire agreement between the parties on its subject and supersedes all prior understandings on it. It may be amended only in writing signed by both parties. The Recipient may not assign it without the Disclosing Party's written consent. No license or other right in the Confidential Information is granted except as stated here. If any provision is held unenforceable, the rest remains in effect. No failure or delay in exercising a right is a waiver of it.

By typing my full name and clicking "I agree", I confirm that I have read this Agreement, that I am authorized to accept it for the company named above, and that I agree to be bound by it.`;

export const PLACEHOLDERS = ['DISCLOSING_PARTY', 'DISCLOSING_STATE', 'PROJECT_NAME', 'RECIPIENT_NAME', 'RECIPIENT_COMPANY', 'RECIPIENT_EMAIL'];

export function renderNda(body, values) {
  return body.replace(/\{\{([A-Z_]+)\}\}/g, (m, key) => (key in values ? String(values[key]) : m));
}
