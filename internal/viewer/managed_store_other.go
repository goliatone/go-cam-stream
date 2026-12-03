//go:build !linux && !darwin

package viewer

import "os"

type managedFiles struct{}

func openManagedFiles(string) (*managedFiles, error)    { return nil, storageFailure() }
func (*managedFiles) read(string) ([]byte, bool, error) { return nil, false, storageFailure() }
func (*managedFiles) writeCandidate([]byte) error       { return storageFailure() }
func (*managedFiles) syncFile(string) error             { return storageFailure() }
func (*managedFiles) syncDir() error                    { return storageFailure() }
func (*managedFiles) rename() error                     { return storageFailure() }
func (*managedFiles) remove(string) error               { return storageFailure() }
func (*managedFiles) close() error                      { return nil }

func (*managedFiles) bind(string) error { return storageFailure() }

func (*managedFiles) openClip(string, bool) (*os.File, error) { return nil, storageFailure() }
func (*managedFiles) renameClip(string, string) error         { return storageFailure() }
func (*managedFiles) clipNames() ([]string, error)            { return nil, storageFailure() }
