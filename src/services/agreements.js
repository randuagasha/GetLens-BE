export const AGREEMENT_VERSIONS = Object.freeze({
  TERMS_AND_CONDITIONS: "2026-12-12",
  PRIVACY_POLICY: "2026-12-12",
});

export const AGREEMENT_DOCUMENTS = Object.freeze({
  terms: {
    type: "TERMS_AND_CONDITIONS",
    version: AGREEMENT_VERSIONS.TERMS_AND_CONDITIONS,
    title: "GetLens Account Terms",
    sections: [
      { heading: "Using your account", paragraphs: ["Use an email address you control and keep your password private. You are responsible for activity performed through your account."] },
      { heading: "Account verification", paragraphs: ["GetLens sends a one-time code to verify the email address used during registration. Your account cannot sign in until verification is complete."] },
      { heading: "Equipment rentals", paragraphs: ["Creating an account does not reserve equipment or create a rental or payment commitment. Rental dates, availability, collection, return, and payment terms must be shown for review before a rental can be confirmed."] },
      { heading: "Account safety", paragraphs: ["Do not use the service to impersonate someone else, interfere with the service, or attempt to access another person's account."] },
    ],
  },
  privacy: {
    type: "PRIVACY_POLICY",
    version: AGREEMENT_VERSIONS.PRIVACY_POLICY,
    title: "GetLens Account Privacy Notice",
    sections: [
      { heading: "Information used for registration", paragraphs: ["GetLens stores your email address, a password hash, account status, and the versions and time of the account documents you accept. The verification system stores a keyed code hash, expiry, attempt count, and use time; it does not store the code itself."] },
      { heading: "Verification email", paragraphs: ["Your email address and verification code are sent through the configured Gmail SMTP service so the address can be verified."] },
      { heading: "Security records", paragraphs: ["The account acceptance record may include the request IP address and browser user-agent for audit and security purposes. These are not shown in the public account interface."] },
      { heading: "Storage and retention", paragraphs: ["Account and verification records are stored in the PostgreSQL database configured for GetLens. A specific deletion and retention schedule has not yet been published; the operator should define it before public launch."] },
      { heading: "Changes", paragraphs: ["GetLens records the version of these documents accepted at registration. Updated documents should be presented for review when the registration terms change."] },
    ],
  },
});

export function publicAgreementDocuments() {
  return AGREEMENT_DOCUMENTS;
}
