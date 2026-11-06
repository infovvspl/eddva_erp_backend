-- A driver's `status` stayed 'active' even after license_expiry passed —
-- nothing ever derived it from the expiry date. Adds the value the service
-- layer now computes live (see drivers.service.ts withEffectiveStatus()).
ALTER TYPE "TransportDriverStatus" ADD VALUE 'license_expired';
