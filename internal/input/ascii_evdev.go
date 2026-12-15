package input

// asciiToEvdev maps printable US-QWERTY ASCII characters (plus \n and \t) to Linux evdev keycodes
// and Shift state so ASCII text_commit can be injected natively via XTest/uinput in <1ms without
// spawning external tools like xdotool.
func asciiToEvdev(r rune) (kc uint16, shift bool, ok bool) {
	switch r {
	case ' ':
		return 57, false, true
	case '\t':
		return 15, false, true
	case '\n', '\r':
		return 28, false, true
	case 'a':
		return 30, false, true
	case 'b':
		return 48, false, true
	case 'c':
		return 46, false, true
	case 'd':
		return 32, false, true
	case 'e':
		return 18, false, true
	case 'f':
		return 33, false, true
	case 'g':
		return 34, false, true
	case 'h':
		return 35, false, true
	case 'i':
		return 23, false, true
	case 'j':
		return 36, false, true
	case 'k':
		return 37, false, true
	case 'l':
		return 38, false, true
	case 'm':
		return 50, false, true
	case 'n':
		return 49, false, true
	case 'o':
		return 24, false, true
	case 'p':
		return 25, false, true
	case 'q':
		return 16, false, true
	case 'r':
		return 19, false, true
	case 's':
		return 31, false, true
	case 't':
		return 20, false, true
	case 'u':
		return 22, false, true
	case 'v':
		return 47, false, true
	case 'w':
		return 17, false, true
	case 'x':
		return 45, false, true
	case 'y':
		return 21, false, true
	case 'z':
		return 44, false, true
	case 'A':
		return 30, true, true
	case 'B':
		return 48, true, true
	case 'C':
		return 46, true, true
	case 'D':
		return 32, true, true
	case 'E':
		return 18, true, true
	case 'F':
		return 33, true, true
	case 'G':
		return 34, true, true
	case 'H':
		return 35, true, true
	case 'I':
		return 23, true, true
	case 'J':
		return 36, true, true
	case 'K':
		return 37, true, true
	case 'L':
		return 38, true, true
	case 'M':
		return 50, true, true
	case 'N':
		return 49, true, true
	case 'O':
		return 24, true, true
	case 'P':
		return 25, true, true
	case 'Q':
		return 16, true, true
	case 'R':
		return 19, true, true
	case 'S':
		return 31, true, true
	case 'T':
		return 20, true, true
	case 'U':
		return 22, true, true
	case 'V':
		return 47, true, true
	case 'W':
		return 17, true, true
	case 'X':
		return 45, true, true
	case 'Y':
		return 21, true, true
	case 'Z':
		return 44, true, true
	case '1':
		return 2, false, true
	case '2':
		return 3, false, true
	case '3':
		return 4, false, true
	case '4':
		return 5, false, true
	case '5':
		return 6, false, true
	case '6':
		return 7, false, true
	case '7':
		return 8, false, true
	case '8':
		return 9, false, true
	case '9':
		return 10, false, true
	case '0':
		return 11, false, true
	case '!':
		return 2, true, true
	case '@':
		return 3, true, true
	case '#':
		return 4, true, true
	case '$':
		return 5, true, true
	case '%':
		return 6, true, true
	case '^':
		return 7, true, true
	case '&':
		return 8, true, true
	case '*':
		return 9, true, true
	case '(':
		return 10, true, true
	case ')':
		return 11, true, true
	case '-':
		return 12, false, true
	case '_':
		return 12, true, true
	case '=':
		return 13, false, true
	case '+':
		return 13, true, true
	case '[':
		return 26, false, true
	case '{':
		return 26, true, true
	case ']':
		return 27, false, true
	case '}':
		return 27, true, true
	case '\\':
		return 43, false, true
	case '|':
		return 43, true, true
	case ';':
		return 39, false, true
	case ':':
		return 39, true, true
	case '\'':
		return 40, false, true
	case '"':
		return 40, true, true
	case '`':
		return 41, false, true
	case '~':
		return 41, true, true
	case ',':
		return 51, false, true
	case '<':
		return 51, true, true
	case '.':
		return 52, false, true
	case '>':
		return 52, true, true
	case '/':
		return 53, false, true
	case '?':
		return 53, true, true
	default:
		return 0, false, false
	}
}

// isPureTypableASCII reports whether every rune in s can be injected natively via evdev/XTest keystrokes.
func isPureTypableASCII(s string) bool {
	if s == "" {
		return false
	}
	for _, r := range s {
		if _, _, ok := asciiToEvdev(r); !ok {
			return false
		}
	}
	return true
}
