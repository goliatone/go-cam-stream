package api

const SetDevicePrivacyCommand = "camera.privacy.set.v1"

type PrivacyPhase string

const (
	PrivacyOff     PrivacyPhase = "off"
	PrivacyOn      PrivacyPhase = "on"
	PrivacyPending PrivacyPhase = "pending"
	PrivacyUnknown PrivacyPhase = "unknown"
)

type SetDevicePrivacyRequest struct {
	Mutation
	CatalogRevision  CatalogRevision `json:"catalog_revision"`
	ExpectedRevision uint64          `json:"expected_revision"`
	Enabled          *bool           `json:"enabled"`
}

type PrivacyOperation struct {
	Key     string `json:"operation_key"`
	Enabled bool   `json:"enabled"`
	Outcome string `json:"outcome"`
}

type DevicePrivacySettings struct {
	State           PrivacyPhase      `json:"state"`
	Revision        uint64            `json:"revision"`
	CatalogRevision CatalogRevision   `json:"catalog_revision"`
	Operation       *PrivacyOperation `json:"operation,omitempty"`
}
