// Canada Post: everything the app may ask of it, in one place to import from. The work is in the canadapost-*.js files beside this one.
/**
 * Canada Post Direct REST API & Rating Client
 *
 * Rules of engagement live in docs/canada-post-rating-api.md. Read them before
 * changing anything here: the SOAP/XML service and the username:password Basic
 * pattern were retired, OAuth 2.0 bearer tokens have been mandatory since
 * 2026-04-30, and most examples found online still document the dead pattern.
 *
 * Implements official Canada Post Web Services REST API:
 * - Rating & Pricing: /prod/devportal-portaildesdeveloppeurs/rating/v1/prices
 * - Tracking: /prod/devportal-portaildesdeveloppeurs/tracking/v1/pins/{pin}/summaries
 * - Service Discovery & Connection Test
 * - Offline-first fallback estimation for Canadian domestic and cross-border shipments
 */
export {
  CANADAPOST_PRODUCTION_URL, CANADAPOST_SANDBOX_URL, DEFAULT_CP_API_KEY, DEFAULT_CP_API_SECRET,
  DEFAULT_CP_CUSTOMER_NUMBER, CANADAPOST_CREDENTIAL_FIELDS, readCanadaPostCredentialSet, credentialSetIsConfigured,
  resolveCanadaPostCredentials, migrateCanadaPostCredentials, resolveCanadaPostEnvironment, isValidCustomerNumber,
  normalizeCustomerNumber, hasCanadaPostCredentials, validateCanadaPostAccount, CANADAPOST_OAUTH_HOSTS,
  resolveCanadaPostAuthStrategy, sanitizeCanadaPostCredential, classifyCanadaPostKeyKind, splitCanadaPostApiKey,
  inspectCanadaPostCredentials, isCanadaPostAuthFailure,
} from './canadapost-account.js';
export {
  CANADAPOST_SERVICES, US_STATES, CA_PROVINCES, normalizeStateOrProvince, cleanPostalCode, buildRateScenarioJson,
  parseCanadaPostPriceQuotes, getCanadaPostRates, estimateOfflineCanadaPostRates,
} from './canadapost-rates.js';
export { encodeCode128, generateCode128SvgBars, generateCanadaPostLabelSvg, generateClientCanadaPostLabelBlob } from './canadapost-picture.js';
export {
  lastPurchasedShipmentContext, setLastPurchasedShipmentContext, readLabelArchive, getArchivedShipmentContext,
  listArchivedShipments, markArchivedShipmentsTransmitted, getLastPurchasedShipmentContext,
} from './canadapost-archive.js';
export { describeCanadaPostFailure, describeAppsScriptProxyFailure, unknownPurchaseOutcomeError, executeCanadaPostProxy } from './canadapost-ask.js';
export {
  diagnoseCanadaPostConnection, classifyCanadaPostDiagnosis, testCanadaPostConnection, parseCanadaPostTrackingSummary,
  verifyCanadaPostTrackingPin,
} from './canadapost-test.js';
export { formatHsTariffCode, buildNonContractShipmentJson, parseCanadaPostShipmentResponse, parseShipmentPrice } from './canadapost-parcel.js';
export { buyCanadaPostLabel } from './canadapost-buy.js';
export { fetchCanadaPostLabelArtifact, fetchCanadaPostManifestArtifact, fetchCanadaPostLabelBlob } from './canadapost-label-file.js';
export { refundCanadaPostShipment, voidCanadaPostShipment, transmitCanadaPostShipments } from './canadapost-after.js';
export { getSavedSheetsUrl } from '../sheets-url.js';
export { formatDeclarationId, validateDeclarationId } from '../zonos.js';
