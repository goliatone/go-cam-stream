package api

import (
	"strings"
	"unicode"
	"unicode/utf8"
)

const (
	SaveViewpointCommand    = "camera.viewpoint.save.v1"
	RecallViewpointCommand  = "camera.viewpoint.recall.v1"
	RemoveViewpointCommand  = "camera.viewpoint.remove.v1"
	ResolveViewpointCommand = "camera.viewpoint.resolve.v1"

	OperationViewpointRecall OperationKind = "viewpoint_recall"
)

type Viewpoint struct {
	ID      string `json:"id"`
	Name    string `json:"name"`
	Managed bool   `json:"managed"`
}

type ViewpointList struct {
	Viewpoints      []Viewpoint     `json:"viewpoints"`
	CatalogRevision CatalogRevision `json:"catalog_revision"`
	Revision        uint64          `json:"revision"`
	Capacity        int             `json:"capacity"`
	CanManage       bool            `json:"can_manage"`
	Pending         *Mutation       `json:"pending,omitempty"`
}

type ViewpointAction struct {
	Mutation
	CatalogRevision CatalogRevision `json:"catalog_revision"`
}

type ViewpointMutation struct {
	ViewpointAction
	ExpectedRevision uint64 `json:"expected_revision"`
}

type SaveViewpointRequest struct {
	ViewpointMutation
	Name        string `json:"name"`
	ViewpointID string `json:"viewpoint_id,omitempty"`
}

type ViewpointChange struct {
	Viewpoint Viewpoint `json:"viewpoint"`
	Removed   bool      `json:"removed,omitempty"`
	Revision  uint64    `json:"revision"`
}

const MaxViewpointNameBytes = 80

func ValidViewpointName(name string) bool {
	return name != "" && len(name) <= MaxViewpointNameBytes && name == strings.TrimSpace(name) &&
		utf8.ValidString(name) && !strings.ContainsFunc(name, unicode.IsControl)
}
