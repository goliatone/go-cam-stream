package onvif

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha1" // ONVIF WS-UsernameToken requires SHA-1 for PasswordDigest.
	"encoding/base64"
	"encoding/xml"
	"io"
	"net/http"
	"net/netip"
	"net/url"
	"strconv"
	"strings"
	"time"

	cs "github.com/goliatone/go-cam-stream/pkg/camstream"
)

const (
	soapNS   = "http://www.w3.org/2003/05/soap-envelope"
	deviceNS = "http://www.onvif.org/ver10/device/wsdl"
	mediaNS  = "http://www.onvif.org/ver10/media/wsdl"
	ptzNS    = "http://www.onvif.org/ver20/ptz/wsdl"
)

type soapCode struct {
	Value   string
	Subcode *soapCode
}

type endpoint struct {
	http               *http.Client
	address            netip.AddrPort
	username, password []byte
}

func (e endpoint) path(address string) string {
	u, err := url.Parse(address)
	if err != nil || u.Scheme != "http" || u.User != nil || u.RawQuery != "" || u.Fragment != "" ||
		!strings.HasPrefix(u.Path, "/") || strings.HasPrefix(u.Path, "//") {
		return ""
	}
	host, err := netip.ParseAddr(u.Hostname())
	port := u.Port()
	if port == "" {
		port = "80"
	}
	if err != nil || host.Unmap() != e.address.Addr() || port != strconv.Itoa(int(e.address.Port())) {
		return ""
	}
	return u.EscapedPath()
}

func (e endpoint) call(ctx context.Context, path, namespace, operation, parameters string, result any) error {
	failed := cs.NewError(cs.CodeSourceUnavailable, nil)
	payload := e.envelope(namespace, operation, parameters)
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, "http://"+e.address.String()+path, strings.NewReader(payload))
	if err != nil {
		return failed
	}
	req.Header.Set("Content-Type", `application/soap+xml; charset=utf-8; action="`+namespace+"/"+operation+`"`)
	res, err := e.http.Do(req)
	if err != nil {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		return cs.NewError(cs.CodeCameraUnreachable, nil)
	}
	defer res.Body.Close()
	if res.StatusCode == http.StatusUnauthorized || res.StatusCode == http.StatusForbidden {
		return cs.NewError(cs.CodeAuthenticationFailed, nil)
	}
	const maxReply = 256 * 1024
	body, err := io.ReadAll(io.LimitReader(res.Body, maxReply+1))
	if err != nil || len(body) > maxReply {
		return failed
	}
	var envelope struct {
		XMLName xml.Name `xml:"http://www.w3.org/2003/05/soap-envelope Envelope"`
		Body    struct {
			Fault *struct {
				Code soapCode `xml:"Code"`
			} `xml:"http://www.w3.org/2003/05/soap-envelope Fault"`
			Response struct {
				XMLName xml.Name
				Inner   []byte `xml:",innerxml"`
			} `xml:",any"`
		} `xml:"http://www.w3.org/2003/05/soap-envelope Body"`
	}
	if xml.Unmarshal(body, &envelope) != nil {
		return failed
	}
	if fault := envelope.Body.Fault; fault != nil {
		for part := &fault.Code; part != nil; part = part.Subcode {
			switch code := part.Value[strings.LastIndexByte(part.Value, ':')+1:]; code {
			case "NotAuthorized":
				return cs.NewError(cs.CodeAuthenticationFailed, nil)
			case "ActionNotSupported", "PTZNotSupported":
				return cs.NewError(cs.CodeUnsupported, nil)
			case "TooManyPresets":
				return cs.NewError(cs.CodeCapacityExceeded, nil)
			case "PresetExist", "MovingPTZ", "NoToken":
				return cs.NewError(cs.CodeConflict, nil)
			}
		}
		return failed
	}
	reply := envelope.Body.Response
	if res.StatusCode != http.StatusOK || reply.XMLName.Space != namespace || reply.XMLName.Local != operation+"Response" {
		return failed
	}
	if result != nil {
		decoder := xml.NewDecoder(io.MultiReader(strings.NewReader("<response>"), bytes.NewReader(reply.Inner), strings.NewReader("</response>")))
		if decoder.Decode(result) != nil {
			return failed
		}
	}
	return nil
}

func (e endpoint) envelope(namespace, operation, parameters string) string {
	var nonce [20]byte
	rand.Read(nonce[:])
	created := time.Now().UTC().Format("2006-01-02T15:04:05Z")
	material := make([]byte, 0, len(nonce)+len(created)+len(e.password))
	material = append(material, nonce[:]...)
	material = append(material, created...)
	material = append(material, e.password...)
	digest := sha1.Sum(material)
	clear(material)

	var body strings.Builder
	body.WriteString(`<s:Envelope xmlns:s="` + soapNS + `" xmlns:n="` + namespace + `"
xmlns:tt="http://www.onvif.org/ver10/schema"
xmlns:w="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-secext-1.0.xsd"
xmlns:u="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-utility-1.0.xsd">
<s:Header><w:Security><w:UsernameToken><w:Username>`)
	escape(&body, string(e.username))
	body.WriteString(`</w:Username><w:Password Type="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-username-token-profile-1.0#PasswordDigest">`)
	body.WriteString(base64.StdEncoding.EncodeToString(digest[:]))
	body.WriteString(`</w:Password><w:Nonce EncodingType="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-soap-message-security-1.0#Base64Binary">`)
	body.WriteString(base64.StdEncoding.EncodeToString(nonce[:]))
	body.WriteString("</w:Nonce><u:Created>" + created + "</u:Created></w:UsernameToken></w:Security></s:Header>")
	body.WriteString("<s:Body><n:" + operation + ">" + parameters + "</n:" + operation + "></s:Body></s:Envelope>")
	return body.String()
}

func escape(w io.Writer, value string) { _ = xml.EscapeText(w, []byte(value)) }
