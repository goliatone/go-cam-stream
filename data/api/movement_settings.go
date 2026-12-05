package api

import "time"

const (
	CreateMovementDraftCommand = "camera.movement.draft.create.v1"
	CheckMovementDraftCommand  = "camera.movement.draft.check.v1"
	TestMovementDraftCommand   = "camera.movement.draft.test.v1"
	SaveMovementDraftCommand   = "camera.movement.draft.save.v1"
	CancelMovementDraftCommand = "camera.movement.draft.cancel.v1"

	OperationMovementCreate OperationKind = "movement_create"
	OperationMovementCheck  OperationKind = "movement_check"
	OperationMovementTest   OperationKind = "movement_test"
	OperationMovementSave   OperationKind = "movement_save"
	OperationMovementCancel OperationKind = "movement_cancel"
)

type MovementSettings struct {
	State           CameraFeatureState `json:"state"`
	Driver          string             `json:"driver,omitempty"`
	Port            uint16             `json:"port,omitempty"`
	InvertPan       bool               `json:"invert_pan"`
	Enabled         bool               `json:"enabled"`
	ReadOnly        bool               `json:"read_only"`
	CanReuseSignIn  bool               `json:"can_reuse_sign_in"`
	SignIn          string             `json:"sign_in,omitempty"`
	CheckedAt       *time.Time         `json:"checked_at,omitempty"`
	CatalogRevision CatalogRevision    `json:"catalog_revision"`
}

type CreateMovementDraftRequest struct {
	Mutation
	CatalogRevision CatalogRevision `json:"catalog_revision"`
	Driver          string          `json:"driver,omitempty"`
	Port            uint16          `json:"port,omitempty"`
	UseCameraSignIn bool            `json:"use_camera_sign_in,omitempty"`
	Credentials     *Credentials    `json:"credentials,omitempty"`
	InvertPan       bool            `json:"invert_pan,omitempty"`
}

func (CreateMovementDraftRequest) String() string   { return "[movement draft redacted]" }
func (CreateMovementDraftRequest) GoString() string { return "[movement draft redacted]" }

type MovementDraftAction struct {
	Mutation
	ExpectedRevision uint64 `json:"expected_revision"`
}

type TestMovementDraftRequest struct {
	MovementDraftAction
	Direction MoveDirection `json:"direction"`
}

type SaveMovementDraftRequest struct {
	MovementDraftAction
	Confirmed bool `json:"confirmed"`
	Enabled   bool `json:"enabled"`
}

type MovementDraft struct {
	ID        string             `json:"id"`
	CameraID  string             `json:"camera_id"`
	Revision  uint64             `json:"revision"`
	ExpiresAt time.Time          `json:"expires_at"`
	State     CameraFeatureState `json:"state"`
	Checked   bool               `json:"checked"`
	Tested    bool               `json:"tested"`
	ReadOnly  bool               `json:"read_only"`
}
