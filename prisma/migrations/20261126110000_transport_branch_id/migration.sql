-- Branch-wise transport: the branch a vehicle, route, driver and passenger belongs to. Add-only: nullable, existing rows keep NULL (= the whole institute).
ALTER TABLE "transport_vehicles" ADD COLUMN "branch_id" TEXT;
CREATE INDEX "transport_vehicles_institute_id_branch_id_idx" ON "transport_vehicles"("institute_id", "branch_id");
ALTER TABLE "transport_routes" ADD COLUMN "branch_id" TEXT;
CREATE INDEX "transport_routes_institute_id_branch_id_idx" ON "transport_routes"("institute_id", "branch_id");
ALTER TABLE "transport_drivers" ADD COLUMN "branch_id" TEXT;
CREATE INDEX "transport_drivers_institute_id_branch_id_idx" ON "transport_drivers"("institute_id", "branch_id");
ALTER TABLE "transport_passengers" ADD COLUMN "branch_id" TEXT;
CREATE INDEX "transport_passengers_institute_id_branch_id_idx" ON "transport_passengers"("institute_id", "branch_id");
