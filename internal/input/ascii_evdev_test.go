package input

import "testing"

func TestASCIIToEvdevCoverage(t *testing.T) {
	// Every printable ASCII character from 0x20 (' ') to 0x7E ('~') must map cleanly.
	for r := rune(0x20); r <= 0x7E; r++ {
		kc, _, ok := asciiToEvdev(r)
		if !ok || kc == 0 {
			t.Fatalf("printable ASCII %q (0x%02x) missing evdev mapping", r, r)
		}
	}
	if !isPureTypableASCII("https://www.baidu.com/s?wd=openclaw&r=1\n") {
		t.Fatalf("expected URL string to be pure typable ASCII")
	}
	if isPureTypableASCII("测试") {
		t.Fatalf("expected CJK text not to be pure ASCII")
	}
	if isPureTypableASCII("hello 测试") {
		t.Fatalf("expected mixed ASCII+CJK text not to be pure ASCII")
	}
	if isPureTypableASCII("") {
		t.Fatalf("expected empty string to return false")
	}
}
