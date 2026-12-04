package tapoarchive

import (
	"context"

	"github.com/goliatone/go-cam-stream/config"
	"github.com/goliatone/go-cam-stream/internal/viewer"
	cs "github.com/goliatone/go-cam-stream/pkg/camstream"
	"github.com/goliatone/go-secrets"
)

func PrivacyBindings(cfg config.DevicePrivacy, resolver viewer.SecretResolver) ([]viewer.PrivacyBinding, error) {
	bindings := make([]viewer.PrivacyBinding, 0, len(cfg.Tapo))
	for _, entry := range cfg.Tapo {
		ref, err := secrets.ParseReference(entry.OwnerPassword)
		if err != nil || resolver == nil || ref.Scheme() != "env" {
			return nil, cs.NewError(cs.CodeInvalidArgument, nil)
		}
		bindings = append(bindings, viewer.PrivacyBinding{Config: entry, Driver: &adapter{
			python: cfg.Python, address: entry.Address, identity: entry.Identity, password: ref, resolver: resolver,
		}})
	}
	return bindings, nil
}

func (a *adapter) ReadPrivacy(ctx context.Context) (config.PrivacyPhase, error) {
	result, err := a.run(ctx, request{Operation: "privacy_read"})
	return result.Privacy, err
}

func (a *adapter) WritePrivacy(ctx context.Context, enabled bool) (config.PrivacyPhase, error) {
	result, err := a.run(ctx, request{Operation: "privacy_write", Enabled: &enabled})
	return result.Privacy, err
}
