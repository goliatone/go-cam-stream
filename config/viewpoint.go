package config

// PresetPosition is the normalized ONVIF pan and tilt position on the
// qualified device. Preset references and positions stay inside the host.
type PresetPosition struct {
	Pan  float64 `json:"pan"`
	Tilt float64 `json:"tilt"`
}

func (p PresetPosition) Valid() bool {
	return p.Pan >= -1 && p.Pan <= 1 && p.Tilt >= -1 && p.Tilt <= 1
}

type DevicePreset struct {
	Token    string         `json:"token"`
	Name     string         `json:"name"`
	Position PresetPosition `json:"position"`
}

func (DevicePreset) String() string   { return "[device preset]" }
func (DevicePreset) GoString() string { return "[device preset]" }

type PresetInventory struct {
	Device   MovementDevice
	Capacity int
	Presets  []DevicePreset
}
