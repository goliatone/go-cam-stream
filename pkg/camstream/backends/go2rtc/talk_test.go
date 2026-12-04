package go2rtc

import (
	"strings"
	"testing"
)

func TestSpeakerAnswerProjectsOnlyOwnedMediaCandidate(t *testing.T) {
	raw := "v=0\r\no=- 1 1 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\na=ice-options:trickle\r\n" +
		"a=candidate:foreign1 1 UDP 1 192.0.2.10 1111 typ host\r\n" +
		"m=audio 9 UDP/TLS/RTP/SAVPF 8\r\na=recvonly\r\na=candidate:foreign2 1 UDP 1 192.0.2.11 2222 typ host\r\n"
	result, err := speakerAnswer(raw, "udp", "198.51.100.1", 15300)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(result, "192.0.2.") || strings.Contains(result, "trickle") ||
		strings.Count(result, "a=candidate:") != 1 || !strings.Contains(result, "198.51.100.1 15300 typ host") ||
		!strings.Contains(result, "a=end-of-candidates") {
		t.Fatal("unexpected speaker answer", result)
	}
}
