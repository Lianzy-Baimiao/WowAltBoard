using System;
using System.Collections.Generic;
using System.Globalization;
using System.Text;
using System.Text.RegularExpressions;

namespace WowAltBoard
{
    public sealed class ScanLua
    {
        public string[] Guids;
        public long WeeklyReset;

        public static ScanLua Read(string text)
        {
            var reader = new Reader(text);
            var globals = reader.Globals();
            var database = Table(globals, "AlterEgoDB");
            var global = Table(database, "global");
            var characters = Table(global, "characters");
            var guids = new List<string>();
            foreach (var entry in characters)
            {
                if (entry.Value == null) continue;
                if (!(entry.Value is Dictionary<string, object>)) throw new FormatException("Invalid character record");
                guids.Add(entry.Key);
            }
            guids.Sort(StringComparer.Ordinal);
            object reset;
            long weeklyReset = 0;
            if (global.TryGetValue("weeklyReset", out reset) && reset is double)
                weeklyReset = Convert.ToInt64(reset, CultureInfo.InvariantCulture);
            return new ScanLua { Guids = guids.ToArray(), WeeklyReset = weeklyReset };
        }

        static Dictionary<string, object> Table(Dictionary<string, object> parent, string name)
        {
            object value;
            if (!parent.TryGetValue(name, out value) || !(value is Dictionary<string, object>))
                throw new FormatException("Missing table: " + name);
            return (Dictionary<string, object>)value;
        }

        sealed class Reader
        {
            readonly string text;
            int position;
            int depth;
            static readonly Regex Number = new Regex(@"\G[+-]?(?:0[xX][0-9a-fA-F]+|(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?)", RegexOptions.CultureInvariant);

            internal Reader(string source) { text = source.TrimStart('\uFEFF'); }
            char Peek { get { return position < text.Length ? text[position] : '\0'; } }
            bool NameStart(char value) { return value == '_' || value >= 'A' && value <= 'Z' || value >= 'a' && value <= 'z'; }

            int LongLevel()
            {
                if (Peek != '[') return -1;
                int cursor = position + 1;
                while (cursor < text.Length && text[cursor] == '=') cursor++;
                return cursor < text.Length && text[cursor] == '[' ? cursor - position - 1 : -1;
            }

            string LongString(int level)
            {
                position += level + 2;
                if (Peek == '\r') position++;
                if (Peek == '\n') position++;
                string close = "]" + new string('=', level) + "]";
                int end = text.IndexOf(close, position, StringComparison.Ordinal);
                if (end < 0) throw new FormatException("Unterminated long string");
                string value = text.Substring(position, end - position);
                position = end + close.Length;
                return value;
            }

            void Trivia()
            {
                for (;;)
                {
                    while (char.IsWhiteSpace(Peek)) position++;
                    if (Peek != '-' || position + 1 >= text.Length || text[position + 1] != '-') return;
                    position += 2;
                    int level = LongLevel();
                    if (level >= 0) LongString(level);
                    else while (Peek != '\0' && Peek != '\n') position++;
                }
            }

            void Expect(char value)
            {
                Trivia();
                if (Peek != value) throw new FormatException("Unexpected token at " + position);
                position++;
            }

            string Name()
            {
                Trivia();
                if (!NameStart(Peek)) throw new FormatException("Expected identifier");
                int start = position++;
                while (NameStart(Peek) || char.IsDigit(Peek)) position++;
                return text.Substring(start, position - start);
            }

            string ShortString()
            {
                char quote = text[position++];
                var result = new StringBuilder();
                while (position < text.Length)
                {
                    char value = text[position++];
                    if (value == quote) return result.ToString();
                    if (value != '\\') { result.Append(value); continue; }
                    if (position == text.Length) break;
                    value = text[position++];
                    if (value >= '0' && value <= '9')
                    {
                        int number = value - '0', digits = 1;
                        while (digits < 3 && Peek >= '0' && Peek <= '9') { number = number * 10 + text[position++] - '0'; digits++; }
                        result.Append((char)(number & 255));
                    }
                    else if (value == 'x')
                    {
                        if (position + 2 > text.Length) throw new FormatException("Invalid hex escape");
                        result.Append((char)int.Parse(text.Substring(position, 2), NumberStyles.HexNumber));
                        position += 2;
                    }
                    else if (value == 'z') { while (char.IsWhiteSpace(Peek)) position++; }
                    else if (value == 'u' && Peek == '{')
                    {
                        int start = ++position;
                        while (Peek != '}' && Peek != '\0') position++;
                        int code = int.Parse(text.Substring(start, position - start), NumberStyles.HexNumber);
                        Expect('}');
                        result.Append(char.ConvertFromUtf32(code));
                    }
                    else
                    {
                        const string escapes = "abfnrtv";
                        const string values = "\a\b\f\n\r\t\v";
                        int index = escapes.IndexOf(value);
                        result.Append(index >= 0 ? values[index] : value);
                    }
                }
                throw new FormatException("Unterminated string");
            }

            object Value()
            {
                Trivia();
                if (Peek == '{') return ReadTable();
                if (Peek == '"' || Peek == '\'') return ShortString();
                int level = LongLevel();
                if (level >= 0) return LongString(level);
                if (NameStart(Peek))
                {
                    string name = Name();
                    if (name == "true") return true;
                    if (name == "false") return false;
                    if (name == "nil") return null;
                    throw new FormatException("Nonliteral value");
                }
                var match = Number.Match(text, position);
                if (!match.Success) throw new FormatException("Expected literal at " + position);
                position += match.Length;
                string raw = match.Value;
                bool negative = raw.StartsWith("-", StringComparison.Ordinal);
                string unsigned = raw.TrimStart('+', '-');
                if (unsigned.StartsWith("0x", StringComparison.OrdinalIgnoreCase))
                    return (double)Convert.ToInt64(unsigned.Substring(2), 16) * (negative ? -1 : 1);
                return double.Parse(raw, CultureInfo.InvariantCulture);
            }

            Dictionary<string, object> ReadTable()
            {
                if (++depth > 128) throw new FormatException("Table nesting too deep");
                Expect('{');
                var result = new Dictionary<string, object>(StringComparer.Ordinal);
                int arrayIndex = 1;
                Trivia();
                while (Peek != '}')
                {
                    string key = null;
                    if (Peek == '[' && LongLevel() < 0)
                    {
                        position++;
                        object parsedKey = Value();
                        if (!(parsedKey is string) && !(parsedKey is double) && !(parsedKey is bool))
                            throw new FormatException("Invalid table key");
                        key = Convert.ToString(parsedKey, CultureInfo.InvariantCulture);
                        Expect(']');
                        Expect('=');
                    }
                    else if (NameStart(Peek))
                    {
                        int start = position;
                        string name = Name();
                        Trivia();
                        if (Peek == '=') { position++; key = name; }
                        else position = start;
                    }
                    if (key == null) key = (arrayIndex++).ToString(CultureInfo.InvariantCulture);
                    result[key] = Value();
                    Trivia();
                    if (Peek == ',' || Peek == ';') { position++; Trivia(); }
                    else if (Peek != '}') throw new FormatException("Missing table separator");
                }
                position++;
                depth--;
                return result;
            }

            internal Dictionary<string, object> Globals()
            {
                var result = new Dictionary<string, object>(StringComparer.Ordinal);
                Trivia();
                while (position < text.Length)
                {
                    string name = Name();
                    Expect('=');
                    result[name] = Value();
                    Trivia();
                    if (Peek == ';') { position++; Trivia(); }
                }
                return result;
            }
        }
    }
}
