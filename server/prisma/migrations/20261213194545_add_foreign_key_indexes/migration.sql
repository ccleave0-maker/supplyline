-- CreateIndex
CREATE INDEX "ApInvoice_purchaseOrderId_idx" ON "ApInvoice"("purchaseOrderId");

-- CreateIndex
CREATE INDEX "ApInvoice_siteId_idx" ON "ApInvoice"("siteId");

-- CreateIndex
CREATE INDEX "ApInvoice_vendorId_idx" ON "ApInvoice"("vendorId");

-- CreateIndex
CREATE INDEX "ApInvoiceLine_invoiceId_idx" ON "ApInvoiceLine"("invoiceId");

-- CreateIndex
CREATE INDEX "ApInvoiceLine_poLineId_idx" ON "ApInvoiceLine"("poLineId");

-- CreateIndex
CREATE INDEX "ArInvoice_customerId_idx" ON "ArInvoice"("customerId");

-- CreateIndex
CREATE INDEX "ArInvoice_siteId_idx" ON "ArInvoice"("siteId");

-- CreateIndex
CREATE INDEX "ArInvoiceLine_invoiceId_idx" ON "ArInvoiceLine"("invoiceId");

-- CreateIndex
CREATE INDEX "ArPayment_invoiceId_idx" ON "ArPayment"("invoiceId");

-- CreateIndex
CREATE INDEX "AuthIdentity_userId_idx" ON "AuthIdentity"("userId");

-- CreateIndex
CREATE INDEX "BOLLine_dropStopId_idx" ON "BOLLine"("dropStopId");

-- CreateIndex
CREATE INDEX "BOLLine_forSiteId_idx" ON "BOLLine"("forSiteId");

-- CreateIndex
CREATE INDEX "BOLLine_orderLineId_idx" ON "BOLLine"("orderLineId");

-- CreateIndex
CREATE INDEX "BOLLine_pickupStopId_idx" ON "BOLLine"("pickupStopId");

-- CreateIndex
CREATE INDEX "BOLLine_purchaseOrderLineId_idx" ON "BOLLine"("purchaseOrderLineId");

-- CreateIndex
CREATE INDEX "BOLLine_sourceLotId_idx" ON "BOLLine"("sourceLotId");

-- CreateIndex
CREATE INDEX "BillOfLading_carrierContactId_idx" ON "BillOfLading"("carrierContactId");

-- CreateIndex
CREATE INDEX "BillOfLading_createdById_idx" ON "BillOfLading"("createdById");

-- CreateIndex
CREATE INDEX "BillOfLading_siteId_idx" ON "BillOfLading"("siteId");

-- CreateIndex
CREATE INDEX "BillOfLading_trailerId_idx" ON "BillOfLading"("trailerId");

-- CreateIndex
CREATE INDEX "BolStop_locationId_idx" ON "BolStop"("locationId");

-- CreateIndex
CREATE INDEX "ComplianceRecord_contactId_idx" ON "ComplianceRecord"("contactId");

-- CreateIndex
CREATE INDEX "Contact_organizationId_idx" ON "Contact"("organizationId");

-- CreateIndex
CREATE INDEX "CostCode_siteId_idx" ON "CostCode"("siteId");

-- CreateIndex
CREATE INDEX "CustomColumn_companyId_idx" ON "CustomColumn"("companyId");

-- CreateIndex
CREATE INDEX "CustomValue_orderLineId_idx" ON "CustomValue"("orderLineId");

-- CreateIndex
CREATE INDEX "DeviceRegistration_userId_idx" ON "DeviceRegistration"("userId");

-- CreateIndex
CREATE INDEX "DocumentScan_purchaseOrderId_idx" ON "DocumentScan"("purchaseOrderId");

-- CreateIndex
CREATE INDEX "DocumentScan_yardReceiptId_idx" ON "DocumentScan"("yardReceiptId");

-- CreateIndex
CREATE INDEX "Equipment_currentLocationId_idx" ON "Equipment"("currentLocationId");

-- CreateIndex
CREATE INDEX "EquipmentMovement_bolId_idx" ON "EquipmentMovement"("bolId");

-- CreateIndex
CREATE INDEX "EquipmentMovement_equipmentId_idx" ON "EquipmentMovement"("equipmentId");

-- CreateIndex
CREATE INDEX "EquipmentMovement_fromLocationId_idx" ON "EquipmentMovement"("fromLocationId");

-- CreateIndex
CREATE INDEX "EquipmentMovement_recordedById_idx" ON "EquipmentMovement"("recordedById");

-- CreateIndex
CREATE INDEX "EquipmentMovement_toLocationId_idx" ON "EquipmentMovement"("toLocationId");

-- CreateIndex
CREATE INDEX "FileAsset_connectionId_idx" ON "FileAsset"("connectionId");

-- CreateIndex
CREATE INDEX "FileAsset_documentScanId_idx" ON "FileAsset"("documentScanId");

-- CreateIndex
CREATE INDEX "FileAsset_meetingId_idx" ON "FileAsset"("meetingId");

-- CreateIndex
CREATE INDEX "FileAsset_organizationId_idx" ON "FileAsset"("organizationId");

-- CreateIndex
CREATE INDEX "FileAsset_rentalId_idx" ON "FileAsset"("rentalId");

-- CreateIndex
CREATE INDEX "FileAsset_siteReceiptId_idx" ON "FileAsset"("siteReceiptId");

-- CreateIndex
CREATE INDEX "FileAsset_yardReceiptId_idx" ON "FileAsset"("yardReceiptId");

-- CreateIndex
CREATE INDEX "Invite_companyId_idx" ON "Invite"("companyId");

-- CreateIndex
CREATE INDEX "Invite_invitedById_idx" ON "Invite"("invitedById");

-- CreateIndex
CREATE INDEX "Invite_organizationId_idx" ON "Invite"("organizationId");

-- CreateIndex
CREATE INDEX "Meeting_templateId_idx" ON "Meeting"("templateId");

-- CreateIndex
CREATE INDEX "MeetingActionItem_meetingId_idx" ON "MeetingActionItem"("meetingId");

-- CreateIndex
CREATE INDEX "OrderForm_createdById_idx" ON "OrderForm"("createdById");

-- CreateIndex
CREATE INDEX "OrderForm_submittedById_idx" ON "OrderForm"("submittedById");

-- CreateIndex
CREATE INDEX "PurchaseOrder_deliverToYardId_idx" ON "PurchaseOrder"("deliverToYardId");

-- CreateIndex
CREATE INDEX "PurchaseOrder_equipmentId_idx" ON "PurchaseOrder"("equipmentId");

-- CreateIndex
CREATE INDEX "PurchaseOrder_siteId_idx" ON "PurchaseOrder"("siteId");

-- CreateIndex
CREATE INDEX "PurchaseOrder_vendorId_idx" ON "PurchaseOrder"("vendorId");

-- CreateIndex
CREATE INDEX "PurchaseOrderDocument_projectDocumentId_idx" ON "PurchaseOrderDocument"("projectDocumentId");

-- CreateIndex
CREATE INDEX "PurchaseOrderLine_orderLineId_idx" ON "PurchaseOrderLine"("orderLineId");

-- CreateIndex
CREATE INDEX "PurchaseOrderLine_purchaseOrderId_idx" ON "PurchaseOrderLine"("purchaseOrderId");

-- CreateIndex
CREATE INDEX "QCDocument_purchaseOrderId_idx" ON "QCDocument"("purchaseOrderId");

-- CreateIndex
CREATE INDEX "QCDocument_siteId_idx" ON "QCDocument"("siteId");

-- CreateIndex
CREATE INDEX "QCDocument_vendorId_idx" ON "QCDocument"("vendorId");

-- CreateIndex
CREATE INDEX "QCDocumentLine_orderLineId_idx" ON "QCDocumentLine"("orderLineId");

-- CreateIndex
CREATE INDEX "Rental_contactId_idx" ON "Rental"("contactId");

-- CreateIndex
CREATE INDEX "ShippingLocation_organizationId_idx" ON "ShippingLocation"("organizationId");

-- CreateIndex
CREATE INDEX "Site_customerId_idx" ON "Site"("customerId");

-- CreateIndex
CREATE INDEX "Site_projectManagerId_idx" ON "Site"("projectManagerId");

-- CreateIndex
CREATE INDEX "SiteContact_contactId_idx" ON "SiteContact"("contactId");

-- CreateIndex
CREATE INDEX "SiteInventoryItem_siteId_idx" ON "SiteInventoryItem"("siteId");

-- CreateIndex
CREATE INDEX "SiteMembership_userId_idx" ON "SiteMembership"("userId");

-- CreateIndex
CREATE INDEX "SiteNotifyRule_userId_idx" ON "SiteNotifyRule"("userId");

-- CreateIndex
CREATE INDEX "SitePost_siteId_idx" ON "SitePost"("siteId");

-- CreateIndex
CREATE INDEX "SitePost_userId_idx" ON "SitePost"("userId");

-- CreateIndex
CREATE INDEX "SiteReceipt_bolId_idx" ON "SiteReceipt"("bolId");

-- CreateIndex
CREATE INDEX "SiteReceipt_receivedById_idx" ON "SiteReceipt"("receivedById");

-- CreateIndex
CREATE INDEX "SiteReceipt_siteId_idx" ON "SiteReceipt"("siteId");

-- CreateIndex
CREATE INDEX "SiteReceipt_stopId_idx" ON "SiteReceipt"("stopId");

-- CreateIndex
CREATE INDEX "SiteReceiptLine_bolLineId_idx" ON "SiteReceiptLine"("bolLineId");

-- CreateIndex
CREATE INDEX "SiteReceiptLine_siteReceiptId_idx" ON "SiteReceiptLine"("siteReceiptId");

-- CreateIndex
CREATE INDEX "StorageConnection_organizationId_idx" ON "StorageConnection"("organizationId");

-- CreateIndex
CREATE INDEX "SubHoldback_contactId_idx" ON "SubHoldback"("contactId");

-- CreateIndex
CREATE INDEX "SubcontractDocument_contactId_idx" ON "SubcontractDocument"("contactId");

-- CreateIndex
CREATE INDEX "SubcontractDocument_siteId_idx" ON "SubcontractDocument"("siteId");

-- CreateIndex
CREATE INDEX "User_companyId_idx" ON "User"("companyId");

-- CreateIndex
CREATE INDEX "User_organizationId_idx" ON "User"("organizationId");

-- CreateIndex
CREATE INDEX "Vendor_contactId_idx" ON "Vendor"("contactId");

-- CreateIndex
CREATE INDEX "YardCompany_companyId_idx" ON "YardCompany"("companyId");

-- CreateIndex
CREATE INDEX "YardInventoryItem_companyId_idx" ON "YardInventoryItem"("companyId");

-- CreateIndex
CREATE INDEX "YardInventoryItem_equipmentId_idx" ON "YardInventoryItem"("equipmentId");

-- CreateIndex
CREATE INDEX "YardInventoryItem_finalSiteId_idx" ON "YardInventoryItem"("finalSiteId");

-- CreateIndex
CREATE INDEX "YardInventoryItem_parentLotId_idx" ON "YardInventoryItem"("parentLotId");

-- CreateIndex
CREATE INDEX "YardReceipt_orderFormId_idx" ON "YardReceipt"("orderFormId");

-- CreateIndex
CREATE INDEX "YardReceipt_purchaseOrderId_idx" ON "YardReceipt"("purchaseOrderId");

-- CreateIndex
CREATE INDEX "YardReceipt_receivedById_idx" ON "YardReceipt"("receivedById");

-- CreateIndex
CREATE INDEX "YardReceipt_returnBolId_idx" ON "YardReceipt"("returnBolId");

-- CreateIndex
CREATE INDEX "YardReceipt_yardId_idx" ON "YardReceipt"("yardId");

-- CreateIndex
CREATE INDEX "YardReceiptLine_bolLineId_idx" ON "YardReceiptLine"("bolLineId");

-- CreateIndex
CREATE INDEX "YardReceiptLine_orderLineId_idx" ON "YardReceiptLine"("orderLineId");

-- CreateIndex
CREATE INDEX "YardReceiptLine_purchaseOrderLineId_idx" ON "YardReceiptLine"("purchaseOrderLineId");

-- CreateIndex
CREATE INDEX "YardReceiptLine_yardReceiptId_idx" ON "YardReceiptLine"("yardReceiptId");
