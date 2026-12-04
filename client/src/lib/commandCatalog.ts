import type { ParsedHelpFlag } from '../types/api';

export type CommandCategoryId =
  | 'files'
  | 'text'
  | 'encoding'
  | 'forensics'
  | 'network'
  | 'binary';

export interface CuratedFlagDef extends ParsedHelpFlag {
  example?: string;
  source: 'curated' | 'live';
}

export interface CatalogCommand {
  name: string;
  category: CommandCategoryId;
  summary: string;
  acceptsTargetFile: boolean;
  targetArgPrefix?: string;
  examples: string[];
  flags: CuratedFlagDef[];
}

export const COMMAND_CATEGORIES: { id: CommandCategoryId; label: string }[] = [
  { id: 'files', label: 'Files & Navigation' },
  { id: 'text', label: 'Text & Pipes' },
  { id: 'encoding', label: 'Encoding & Archives' },
  { id: 'forensics', label: 'Forensics & Stego' },
  { id: 'network', label: 'Network, Web & Crypto' },
  { id: 'binary', label: 'Binary & Reversing' },
];

function cf(
  flag: string,
  description: string,
  opts: {
    short?: string;
    long?: string;
    takesValue?: boolean;
    attachWithEquals?: boolean;
    argHint?: string;
    example?: string;
    section?: string;
  } = {},
): CuratedFlagDef {
  return {
    flag,
    short: opts.short,
    long: opts.long,
    takesValue: Boolean(opts.takesValue),
    attachWithEquals: opts.attachWithEquals,
    argHint: opts.argHint,
    description,
    example: opts.example,
    section: opts.section,
    source: 'curated',
  };
}

export const COMMAND_CATALOG: CatalogCommand[] = [
  // Files & Navigation
  {
    name: 'ls',
    category: 'files',
    summary: 'List directory contents, hidden dotfiles, permissions, and sizes.',
    acceptsTargetFile: false,
    examples: ['ls -la', 'ls -lah --color=auto'],
    flags: [
      cf('-la', 'Long format including hidden dotfiles', { example: 'ls -la' }),
      cf('-l', 'Use a long listing format', { short: '-l', example: 'ls -l' }),
      cf('-a', 'Include entries starting with dot', { short: '-a', long: '--all', example: 'ls -a' }),
      cf('-h', 'Human-readable sizes (KB, MB)', { short: '-h', long: '--human-readable', example: 'ls -lh' }),
      cf('-R', 'List subdirectories recursively', { short: '-R', long: '--recursive', example: 'ls -laR' }),
      cf('-t', 'Sort by modification time, newest first', { short: '-t', example: 'ls -lt' }),
    ],
  },
  {
    name: 'cat',
    category: 'files',
    summary: 'Print file contents and reveal hidden control bytes or tabs.',
    acceptsTargetFile: true,
    examples: ['cat -A test.txt', 'cat -n notes.txt'],
    flags: [
      cf('-A', 'Show all non-printing chars, tabs, and line endings', { short: '-A', long: '--show-all', example: 'cat -A test.txt' }),
      cf('-n', 'Number all output lines', { short: '-n', long: '--number', example: 'cat -n test.txt' }),
      cf('-b', 'Number nonempty output lines', { short: '-b', long: '--number-nonblank', example: 'cat -b test.txt' }),
      cf('-s', 'Suppress repeated empty output lines', { short: '-s', long: '--squeeze-blank', example: 'cat -s test.txt' }),
    ],
  },
  {
    name: 'file',
    category: 'files',
    summary: 'Identify file type from magic bytes regardless of extension.',
    acceptsTargetFile: true,
    examples: ['file -b artifact.bin', 'file -i *'],
    flags: [
      cf('-b', 'Brief mode, omit filename prefix', { short: '-b', long: '--brief', example: 'file -b artifact.bin' }),
      cf('-i', 'Output MIME type strings', { short: '-i', long: '--mime', example: 'file -i artifact.bin' }),
      cf('-z', 'Look inside compressed files', { short: '-z', long: '--uncompress', example: 'file -z archive.gz' }),
      cf('-L', 'Follow symlinks when inspecting', { short: '-L', long: '--dereference', example: 'file -L link' }),
    ],
  },
  {
    name: 'find',
    category: 'files',
    summary: 'Search directory trees by name, size, permissions, or user.',
    acceptsTargetFile: false,
    examples: ["find . -type f -name '*.txt'", 'find . -size 1033c ! -executable'],
    flags: [
      cf('-name', 'Match filename against glob pattern', { takesValue: true, argHint: 'PATTERN', example: "find . -name '*.txt'" }),
      cf('-iname', 'Case-insensitive filename match', { takesValue: true, argHint: 'PATTERN', example: "find . -iname '*flag*'" }),
      cf('-type', 'Filter by file type (f, d, l)', { takesValue: true, argHint: 'TYPE', example: 'find . -type f' }),
      cf('-size', 'Filter by file size (e.g. 1033c, +1M)', { takesValue: true, argHint: 'SIZE', example: 'find . -size 1033c' }),
      cf('-perm', 'Match permission bits (e.g. -4000 for SUID)', { takesValue: true, argHint: 'MODE', example: 'find / -perm -4000 2>/dev/null' }),
      cf('-maxdepth', 'Limit directory recursion depth', { takesValue: true, argHint: 'LEVELS', example: 'find . -maxdepth 2' }),
      cf('-user', 'Match files owned by user', { takesValue: true, argHint: 'USER', example: 'find / -user bandit7' }),
      cf('-readable', 'Match files readable by current user', { example: 'find . -type f -readable' }),
    ],
  },
  {
    name: 'stat',
    category: 'files',
    summary: 'Display detailed file metadata, inode, permissions, and MAC timestamps.',
    acceptsTargetFile: true,
    examples: ['stat artifact.bin', "stat -c '%a %s %n' *"],
    flags: [
      cf('-c', 'Use custom format string', { short: '-c', long: '--format', takesValue: true, argHint: 'FORMAT', example: "stat -c '%a %n' file" }),
      cf('-L', 'Follow symbolic links', { short: '-L', long: '--dereference', example: 'stat -L link' }),
      cf('-t', 'Print information in terse form', { short: '-t', long: '--terse', example: 'stat -t file' }),
    ],
  },
  {
    name: 'tree',
    category: 'files',
    summary: 'Render directory structure as an indented tree.',
    acceptsTargetFile: false,
    examples: ['tree -a -L 3', 'tree -sh'],
    flags: [
      cf('-a', 'Include hidden dotfiles', { short: '-a', example: 'tree -a' }),
      cf('-L', 'Max display depth of directory tree', { short: '-L', takesValue: true, argHint: 'LEVEL', example: 'tree -L 2' }),
      cf('-f', 'Print full path prefix for each file', { short: '-f', example: 'tree -f' }),
      cf('-s', 'Print size in bytes of each file', { short: '-s', example: 'tree -sh' }),
      cf('-p', 'Print file permissions for each entry', { short: '-p', example: 'tree -p' }),
    ],
  },
  {
    name: 'chmod',
    category: 'files',
    summary: 'Change file mode bits (make scripts or binaries executable).',
    acceptsTargetFile: true,
    examples: ['chmod +x script.sh', 'chmod 600 id_rsa'],
    flags: [
      cf('+x', 'Add executable permission', { example: 'chmod +x exploit.py' }),
      cf('600', 'Owner read/write only (required for SSH keys)', { example: 'chmod 600 key.pem' }),
      cf('-R', 'Apply changes recursively', { short: '-R', long: '--recursive', example: 'chmod -R u+rwX dir/' }),
      cf('-v', 'Output diagnostic for every file processed', { short: '-v', long: '--verbose', example: 'chmod -v +x bin' }),
    ],
  },
  {
    name: 'diff',
    category: 'files',
    summary: 'Compare two files line by line to spot patched or hidden changes.',
    acceptsTargetFile: false,
    examples: ['diff -u file1.txt file2.txt', 'diff -rq dir1/ dir2/'],
    flags: [
      cf('-u', 'Unified diff format with context lines', { short: '-u', long: '--unified', example: 'diff -u a.txt b.txt' }),
      cf('-y', 'Side-by-side comparison', { short: '-y', long: '--side-by-side', example: 'diff -y a.txt b.txt' }),
      cf('-r', 'Recursively compare subdirectories', { short: '-r', long: '--recursive', example: 'diff -rq dirA dirB' }),
      cf('-i', 'Ignore case differences', { short: '-i', long: '--ignore-case', example: 'diff -i a.txt b.txt' }),
    ],
  },
  {
    name: 'wc',
    category: 'files',
    summary: 'Count lines, words, characters, or bytes from files or stdin.',
    acceptsTargetFile: true,
    examples: ['wc -l words.txt', 'wc -c payload.bin'],
    flags: [
      cf('-l', 'Print newline count', { short: '-l', long: '--lines', example: 'wc -l access.log' }),
      cf('-c', 'Print byte count', { short: '-c', long: '--bytes', example: 'wc -c blob.bin' }),
      cf('-w', 'Print word count', { short: '-w', long: '--words', example: 'wc -w notes.txt' }),
      cf('-m', 'Print character count', { short: '-m', long: '--chars', example: 'wc -m text.txt' }),
    ],
  },
  {
    name: 'head',
    category: 'files',
    summary: 'Print the first N lines or bytes of a file or pipe stream.',
    acceptsTargetFile: true,
    examples: ['head -n 20 access.log', 'head -c 64 blob.bin'],
    flags: [
      cf('-n', 'Print first NUM lines', { short: '-n', long: '--lines', takesValue: true, argHint: 'NUM', example: 'head -n 20 file.txt' }),
      cf('-c', 'Print first BYTES bytes', { short: '-c', long: '--bytes', takesValue: true, argHint: 'BYTES', example: 'head -c 64 file.bin' }),
    ],
  },
  {
    name: 'tail',
    category: 'files',
    summary: 'Print the last N lines or bytes, or skip the first N lines.',
    acceptsTargetFile: true,
    examples: ['tail -n 30 access.log', 'tail -n +2 data.csv'],
    flags: [
      cf('-n', 'Print last NUM lines (use +N to start at line N)', { short: '-n', long: '--lines', takesValue: true, argHint: 'NUM', example: 'tail -n 25 file.txt' }),
      cf('-c', 'Print last BYTES bytes', { short: '-c', long: '--bytes', takesValue: true, argHint: 'BYTES', example: 'tail -c 128 file.bin' }),
    ],
  },

  // Text & Pipes
  {
    name: 'grep',
    category: 'text',
    summary: 'Search files or piped output for literal strings or regex patterns.',
    acceptsTargetFile: true,
    examples: ['grep -in "flag{" test.txt', 'grep -rE "CTF\\{[^}]+\\}" .'],
    flags: [
      cf('-i', 'Ignore case distinctions', { short: '-i', long: '--ignore-case', example: 'grep -i flag dump.txt' }),
      cf('-E', 'Use extended regular expressions', { short: '-E', long: '--extended-regexp', example: "grep -E 'flag\\{.+\\}' dump.txt" }),
      cf('-o', 'Print only matched substrings', { short: '-o', long: '--only-matching', example: "grep -oE 'flag\\{[^}]+\\}' dump.txt" }),
      cf('-r', 'Search directories recursively', { short: '-r', long: '--recursive', example: 'grep -rn password .' }),
      cf('-v', 'Invert match (exclude matching lines)', { short: '-v', long: '--invert-match', example: 'grep -v "^#" config.txt' }),
      cf('-n', 'Prefix output with line numbers', { short: '-n', long: '--line-number', example: 'grep -n secret notes.txt' }),
      cf('-a', 'Process binary files as text', { short: '-a', long: '--text', example: 'grep -a flag image.png' }),
      cf('-e', 'Specify pattern explicitly', { short: '-e', long: '--regexp', takesValue: true, argHint: 'PATTERN', example: 'grep -e flag{' }),
      cf('-C', 'Show NUM lines of surrounding context', { short: '-C', long: '--context', takesValue: true, argHint: 'NUM', example: 'grep -C 3 secret dump.txt' }),
    ],
  },
  {
    name: 'sort',
    category: 'text',
    summary: 'Sort lines alphabetically, numerically, or deduplicated.',
    acceptsTargetFile: true,
    examples: ['sort -u tokens.txt', 'sort -nr counts.txt'],
    flags: [
      cf('-u', 'Keep only unique lines', { short: '-u', long: '--unique', example: 'sort -u words.txt' }),
      cf('-n', 'Compare according to string numerical value', { short: '-n', long: '--numeric-sort', example: 'sort -n nums.txt' }),
      cf('-r', 'Reverse the result of comparisons', { short: '-r', long: '--reverse', example: 'sort -nr counts.txt' }),
      cf('-k', 'Sort via key field definition', { short: '-k', long: '--key', takesValue: true, argHint: 'KEYDEF', example: 'sort -k2,2 -n data.txt' }),
      cf('-t', 'Field separator character', { short: '-t', long: '--field-separator', takesValue: true, argHint: 'SEP', example: 'sort -t: -k3 -n /etc/passwd' }),
    ],
  },
  {
    name: 'uniq',
    category: 'text',
    summary: 'Collapse adjacent duplicate lines, count frequencies, or isolate singles.',
    acceptsTargetFile: true,
    examples: ['sort data.txt | uniq -c | sort -nr', 'sort data.txt | uniq -u'],
    flags: [
      cf('-c', 'Prefix lines by the number of occurrences', { short: '-c', long: '--count', example: 'sort file.txt | uniq -c' }),
      cf('-u', 'Only print lines that appear once (Bandit classic)', { short: '-u', long: '--unique', example: 'sort data.txt | uniq -u' }),
      cf('-d', 'Only print duplicate lines', { short: '-d', long: '--repeated', example: 'sort data.txt | uniq -d' }),
      cf('-i', 'Ignore case when comparing', { short: '-i', long: '--ignore-case', example: 'sort -f data.txt | uniq -ic' }),
    ],
  },
  {
    name: 'tr',
    category: 'text',
    summary: 'Translate, squeeze, or delete characters (ROT13, case, whitespace).',
    acceptsTargetFile: false,
    examples: ["tr 'A-Za-z' 'N-ZA-Mn-za-m'", "tr -d '\\r\\n'"],
    flags: [
      cf('-d', 'Delete characters in SET1', { short: '-d', long: '--delete', takesValue: true, argHint: 'SET1', example: "tr -d ' '" }),
      cf('-s', 'Squeeze repeated characters into one', { short: '-s', long: '--squeeze-repeats', takesValue: true, argHint: 'SET1', example: "tr -s ' '" }),
      cf('-c', 'Complement SET1', { short: '-c', long: '--complement', example: "tr -cd 'A-Za-z0-9{}_'" }),
    ],
  },
  {
    name: 'cut',
    category: 'text',
    summary: 'Extract byte ranges, character columns, or delimited fields.',
    acceptsTargetFile: true,
    examples: ["cut -d ':' -f 1,7 /etc/passwd", 'cut -b 1-16 data.txt'],
    flags: [
      cf('-d', 'Use DELIM instead of TAB as field delimiter', { short: '-d', long: '--delimiter', takesValue: true, argHint: 'DELIM', example: "cut -d ':' -f 2" }),
      cf('-f', 'Select only these fields', { short: '-f', long: '--fields', takesValue: true, argHint: 'LIST', example: 'cut -d, -f 1,3' }),
      cf('-b', 'Select only these byte positions', { short: '-b', long: '--bytes', takesValue: true, argHint: 'BYTES', example: 'cut -b 1-8' }),
      cf('-c', 'Select only these character positions', { short: '-c', long: '--characters', takesValue: true, argHint: 'LIST', example: 'cut -c 1-20' }),
      cf('-s', 'Skip lines that do not contain delimiters', { short: '-s', long: '--only-delimited', example: 'cut -s -d= -f2' }),
    ],
  },
  {
    name: 'awk',
    category: 'text',
    summary: 'Split columns, filter records, and reformat structured logs.',
    acceptsTargetFile: true,
    examples: ["awk '{print $1}' access.log", "awk -F: '{print $1,$NF}'"],
    flags: [
      cf('-F', 'Set input field separator', { short: '-F', takesValue: true, argHint: 'FS', example: "awk -F: '{print $1}'" }),
      cf('-v', 'Assign an awk variable before execution', { short: '-v', takesValue: true, argHint: 'VAR=VAL', example: "awk -v col=2 '{print $col}'" }),
    ],
  },
  {
    name: 'sed',
    category: 'text',
    summary: 'Stream editor for regex substitution, line slicing, and cleanup.',
    acceptsTargetFile: true,
    examples: ["sed -n '1,20p' access.log", "sed 's/foo/bar/g'"],
    flags: [
      cf('-n', 'Suppress automatic printing (use with p)', { short: '-n', long: '--quiet', example: "sed -n '10,25p' file.txt" }),
      cf('-E', 'Use extended regular expressions', { short: '-E', long: '--regexp-extended', example: "sed -E 's/[0-9]+/#/g'" }),
      cf('-e', 'Add script expression to run', { short: '-e', long: '--expression', takesValue: true, argHint: 'SCRIPT', example: "sed -e 's/ //g'" }),
    ],
  },
  {
    name: 'rev',
    category: 'text',
    summary: 'Reverse the character order of every line.',
    acceptsTargetFile: true,
    examples: ['rev text.txt', 'echo "}galf{" | rev'],
    flags: [],
  },
  {
    name: 'tee',
    category: 'text',
    summary: 'Write stdin to a file while passing it down the pipe.',
    acceptsTargetFile: false,
    examples: ['strings dump.bin | tee strings.out | grep flag'],
    flags: [
      cf('-a', 'Append to the given files instead of overwriting', { short: '-a', long: '--append', example: 'tee -a log.txt' }),
    ],
  },
  {
    name: 'xargs',
    category: 'text',
    summary: 'Build and run commands from standard input items.',
    acceptsTargetFile: false,
    examples: ['find . -name "*.txt" -print0 | xargs -0 grep flag', 'xargs -n 1 echo'],
    flags: [
      cf('-0', 'Input items are NUL-terminated (pair with find -print0)', { short: '-0', long: '--null', example: 'xargs -0 file' }),
      cf('-n', 'Use at most MAX_ARGS arguments per command line', { short: '-n', long: '--max-args', takesValue: true, argHint: 'MAX', example: 'xargs -n 1' }),
      cf('-I', 'Replace occurrences of REPLACE_STR in arguments', { short: '-I', takesValue: true, argHint: 'STR', example: 'xargs -I {} file {}' }),
      cf('-P', 'Run up to MAX_PROCS processes in parallel', { short: '-P', long: '--max-procs', takesValue: true, argHint: 'NUM', example: 'xargs -P 4' }),
    ],
  },

  // Encoding & Archives
  {
    name: 'base64',
    category: 'encoding',
    summary: 'Encode or decode Base64 streams.',
    acceptsTargetFile: true,
    examples: ['base64 -d payload.b64', 'base64 -w 0 blob.bin'],
    flags: [
      cf('-d', 'Decode Base64 input', { short: '-d', long: '--decode', example: 'base64 -d encoded.txt' }),
      cf('-i', 'Ignore non-alphabet characters when decoding', { short: '-i', long: '--ignore-garbage', example: 'base64 -di encoded.txt' }),
      cf('-w', 'Wrap encoded lines after COLS chars (0 disables)', { short: '-w', long: '--wrap', takesValue: true, argHint: 'COLS', example: 'base64 -w 0 file.bin' }),
    ],
  },
  {
    name: 'base32',
    category: 'encoding',
    summary: 'Encode or decode Base32 streams.',
    acceptsTargetFile: true,
    examples: ['base32 -d payload.b32'],
    flags: [
      cf('-d', 'Decode Base32 input', { short: '-d', long: '--decode', example: 'base32 -d encoded.txt' }),
      cf('-i', 'Ignore non-alphabet characters when decoding', { short: '-i', long: '--ignore-garbage', example: 'base32 -di encoded.txt' }),
      cf('-w', 'Wrap encoded lines after COLS chars (0 disables)', { short: '-w', long: '--wrap', takesValue: true, argHint: 'COLS', example: 'base32 -w 0 file.bin' }),
    ],
  },
  {
    name: 'xxd',
    category: 'encoding',
    summary: 'Create hex dumps or reverse hex text back into raw binary.',
    acceptsTargetFile: true,
    examples: ['xxd -l 128 artifact.bin', 'xxd -r hexdump.txt out.bin'],
    flags: [
      cf('-r', 'Reverse operation: convert hex dump back to binary', { short: '-r', example: 'xxd -r dump.hex out.bin' }),
      cf('-p', 'Plain continuous hex dump without offsets/ASCII', { short: '-p', example: 'xxd -p -c 0 file.bin' }),
      cf('-l', 'Stop after LEN octets', { short: '-l', takesValue: true, argHint: 'LEN', example: 'xxd -l 256 file.bin' }),
      cf('-s', 'Start at OFFSET bytes (supports 0x hex)', { short: '-s', takesValue: true, argHint: 'OFFSET', example: 'xxd -s 0x80 -l 64 file.bin' }),
      cf('-c', 'Format COLS octets per line', { short: '-c', takesValue: true, argHint: 'COLS', example: 'xxd -c 16 file.bin' }),
      cf('-b', 'Binary digit dump instead of hex', { short: '-b', example: 'xxd -b -l 32 file.bin' }),
      cf('-g', 'Group BYTES octets together', { short: '-g', takesValue: true, argHint: 'BYTES', example: 'xxd -g 1 file.bin' }),
    ],
  },
  {
    name: 'hexdump',
    category: 'encoding',
    summary: 'Display file bytes in canonical hex + ASCII or custom formats.',
    acceptsTargetFile: true,
    examples: ['hexdump -C -n 128 artifact.bin'],
    flags: [
      cf('-C', 'Canonical hex+ASCII display', { short: '-C', long: '--canonical', example: 'hexdump -C file.bin' }),
      cf('-n', 'Interpret only LENGTH bytes of input', { short: '-n', long: '--length', takesValue: true, argHint: 'LENGTH', example: 'hexdump -C -n 64 file.bin' }),
      cf('-s', 'Skip OFFSET bytes from beginning', { short: '-s', long: '--skip', takesValue: true, argHint: 'OFFSET', example: 'hexdump -C -s 0x40 file.bin' }),
      cf('-v', 'Display all lines instead of asterisk squeezing', { short: '-v', long: '--no-squeezing', example: 'hexdump -Cv file.bin' }),
    ],
  },
  {
    name: 'od',
    category: 'encoding',
    summary: 'Dump files in octal, hex, decimal, or ASCII character modes.',
    acceptsTargetFile: true,
    examples: ['od -tx1 -tc artifact.bin'],
    flags: [
      cf('-A', 'Address radix: d, o, x, or n (none)', { short: '-A', long: '--address-radix', takesValue: true, argHint: 'RADIX', example: 'od -Ax -tx1 file.bin' }),
      cf('-t', 'Output format type (x1, c, d1, o1)', { short: '-t', long: '--format', takesValue: true, argHint: 'TYPE', example: 'od -tx1 -tc file.bin' }),
      cf('-N', 'Limit dump to BYTES bytes', { short: '-N', long: '--read-bytes', takesValue: true, argHint: 'BYTES', example: 'od -N 64 -tx1 file.bin' }),
    ],
  },
  {
    name: 'strings',
    category: 'encoding',
    summary: 'Extract printable ASCII or UTF-16 strings from binary blobs.',
    acceptsTargetFile: true,
    examples: ['strings -n 6 artifact.bin | grep -i flag', 'strings -el app.exe'],
    flags: [
      cf('-n', 'Minimum string length (default 4)', { short: '-n', long: '--bytes', takesValue: true, argHint: 'MIN', example: 'strings -n 6 dump.bin' }),
      cf('-t', 'Print byte offset radix (x=hex, d=dec, o=oct)', { short: '-t', long: '--radix', takesValue: true, argHint: 'RADIX', example: 'strings -t x dump.bin' }),
      cf('-e', 'Character encoding (s=7bit, l=16-bit LE, b=16-bit BE)', { short: '-e', long: '--encoding', takesValue: true, argHint: 'ENC', example: 'strings -el dump.bin' }),
      cf('-a', 'Scan the entire file, not just initialized data sections', { short: '-a', long: '--all', example: 'strings -a bin' }),
    ],
  },
  {
    name: 'tar',
    category: 'encoding',
    summary: 'List or extract `.tar`, `.tar.gz`, `.tar.bz2`, and `.tar.xz` archives.',
    acceptsTargetFile: true,
    examples: ['tar -tf archive.tar.gz', 'tar -xf archive.tar.gz'],
    flags: [
      cf('-t', 'List contents of an archive', { short: '-t', long: '--list', example: 'tar -tf bundle.tar' }),
      cf('-x', 'Extract files from an archive', { short: '-x', long: '--extract', example: 'tar -xf bundle.tar' }),
      cf('-f', 'Archive filename', { short: '-f', long: '--file', takesValue: true, argHint: 'ARCHIVE', example: 'tar -xf bundle.tar' }),
      cf('-v', 'Verbosely list files processed', { short: '-v', long: '--verbose', example: 'tar -xvf bundle.tar' }),
      cf('-C', 'Change to DIR before extracting', { short: '-C', long: '--directory', takesValue: true, argHint: 'DIR', example: 'tar -xf bundle.tar -C out/' }),
      cf('-z', 'Filter archive through gzip', { short: '-z', long: '--gzip', example: 'tar -xzf bundle.tgz' }),
      cf('-j', 'Filter archive through bzip2', { short: '-j', long: '--bzip2', example: 'tar -xjf bundle.tbz2' }),
      cf('-J', 'Filter archive through xz', { short: '-J', long: '--xz', example: 'tar -xJf bundle.txz' }),
    ],
  },
  {
    name: 'gzip',
    category: 'encoding',
    summary: 'Decompress or inspect `.gz` compressed files.',
    acceptsTargetFile: true,
    examples: ['gzip -dc data.gz', 'gzip -l data.gz'],
    flags: [
      cf('-d', 'Decompress input', { short: '-d', long: '--decompress', example: 'gzip -d blob.gz' }),
      cf('-c', 'Write output to stdout, keep original file', { short: '-c', long: '--stdout', example: 'gzip -dc blob.gz' }),
      cf('-l', 'List compressed and uncompressed sizes', { short: '-l', long: '--list', example: 'gzip -l blob.gz' }),
      cf('-k', 'Keep input files during decompression', { short: '-k', long: '--keep', example: 'gzip -dk blob.gz' }),
    ],
  },
  {
    name: 'bzip2',
    category: 'encoding',
    summary: 'Decompress `.bz2` compressed files.',
    acceptsTargetFile: true,
    examples: ['bzip2 -dc data.bz2'],
    flags: [
      cf('-d', 'Force decompression', { short: '-d', long: '--decompress', example: 'bzip2 -d data.bz2' }),
      cf('-c', 'Decompress to standard output', { short: '-c', long: '--stdout', example: 'bzip2 -dc data.bz2' }),
      cf('-k', 'Keep input files', { short: '-k', long: '--keep', example: 'bzip2 -dk data.bz2' }),
    ],
  },
  {
    name: 'xz',
    category: 'encoding',
    summary: 'Decompress or inspect `.xz` and `.lzma` files.',
    acceptsTargetFile: true,
    examples: ['xz -dc data.xz', 'xz -l data.xz'],
    flags: [
      cf('-d', 'Decompress input', { short: '-d', long: '--decompress', example: 'xz -d data.xz' }),
      cf('-c', 'Write to stdout and do not delete input', { short: '-c', long: '--stdout', example: 'xz -dc data.xz' }),
      cf('-l', 'Print information about `.xz` files', { short: '-l', long: '--list', example: 'xz -l data.xz' }),
      cf('-k', 'Keep input files', { short: '-k', long: '--keep', example: 'xz -dk data.xz' }),
    ],
  },
  {
    name: 'unzip',
    category: 'encoding',
    summary: 'List, test, or extract ZIP archives.',
    acceptsTargetFile: true,
    examples: ['unzip -l vault.zip', 'unzip -P password vault.zip'],
    flags: [
      cf('-l', 'List archive files without extracting', { short: '-l', example: 'unzip -l vault.zip' }),
      cf('-P', 'Decrypt encrypted entries with PASSWORD', { short: '-P', takesValue: true, argHint: 'PASSWORD', example: 'unzip -P anvil vault.zip' }),
      cf('-d', 'Extract files into DIR', { short: '-d', takesValue: true, argHint: 'DIR', example: 'unzip vault.zip -d out/' }),
      cf('-p', 'Extract files to stdout pipe', { short: '-p', example: 'unzip -p vault.zip flag.txt' }),
    ],
  },
  {
    name: '7z',
    category: 'encoding',
    summary: 'List or extract 7z, ZIP, ISO, and disk archives.',
    acceptsTargetFile: true,
    examples: ['7z l archive.7z', '7z x -oout/ archive.7z'],
    flags: [
      cf('l', 'List contents of archive', { example: '7z l archive.7z' }),
      cf('x', 'Extract files with full paths', { example: '7z x archive.7z' }),
      cf('-p', 'Specify archive password (attach directly: -pPASS)', { takesValue: true, attachWithEquals: false, argHint: 'PASSWORD', example: '7z x -panvil archive.zip' }),
      cf('-o', 'Set output directory (attach directly: -oDIR)', { takesValue: true, argHint: 'DIR', example: '7z x -oextracted archive.zip' }),
    ],
  },
  {
    name: 'dd',
    category: 'encoding',
    summary: 'Slice exact byte ranges or carve raw offsets from binary images.',
    acceptsTargetFile: true,
    targetArgPrefix: 'if=',
    examples: ['dd if=image.bin bs=1 skip=128 count=64 status=none'],
    flags: [
      cf('if=', 'Input file path', { takesValue: true, attachWithEquals: true, argHint: 'FILE', example: 'dd if=image.bin' }),
      cf('of=', 'Output file path', { takesValue: true, attachWithEquals: true, argHint: 'FILE', example: 'dd if=image.bin of=slice.bin' }),
      cf('bs=', 'Read and write up to BYTES bytes at a time', { takesValue: true, attachWithEquals: true, argHint: 'BYTES', example: 'dd bs=1' }),
      cf('skip=', 'Skip N ibs-sized blocks at start of input', { takesValue: true, attachWithEquals: true, argHint: 'N', example: 'dd bs=1 skip=512' }),
      cf('count=', 'Copy only N input blocks', { takesValue: true, attachWithEquals: true, argHint: 'N', example: 'dd bs=1 count=1024' }),
      cf('status=none', 'Suppress transfer statistics on stderr', { example: 'dd bs=1 skip=64 status=none' }),
    ],
  },

  // Forensics & Stego
  {
    name: 'exiftool',
    category: 'forensics',
    summary: 'Read EXIF, XMP, IPTC, GPS coordinates, and embedded metadata tags.',
    acceptsTargetFile: true,
    examples: ['exiftool -a -u -g1 image.jpg', 'exiftool -n -GPSLatitude -GPSLongitude image.jpg'],
    flags: [
      cf('-a', 'Allow duplicate tags to be extracted', { short: '-a', example: 'exiftool -a photo.jpg' }),
      cf('-u', 'Extract unknown tags as well', { short: '-u', example: 'exiftool -a -u photo.jpg' }),
      cf('-g1', 'Organize output by tag group level 1', { example: 'exiftool -g1 photo.jpg' }),
      cf('-n', 'Print values in raw machine-readable numeric form', { short: '-n', example: 'exiftool -n photo.jpg' }),
      cf('-b', 'Output tag values as raw binary (e.g. -ThumbnailImage)', { short: '-b', example: 'exiftool -b -ThumbnailImage photo.jpg' }),
      cf('-j', 'Format output as JSON', { short: '-j', example: 'exiftool -j photo.jpg' }),
    ],
  },
  {
    name: 'binwalk',
    category: 'forensics',
    summary: 'Scan binaries and images for embedded signatures and extract layers.',
    acceptsTargetFile: true,
    examples: ['binwalk image.png', 'binwalk -e image.png'],
    flags: [
      cf('-e', 'Automatically extract known file types', { short: '-e', long: '--extract', example: 'binwalk -e firmware.bin' }),
      cf('-M', 'Recursively scan extracted files (Matryoshka)', { short: '-M', long: '--matryoshka', example: 'binwalk -Me firmware.bin' }),
      cf('-E', 'Plot or inspect file byte entropy', { short: '-E', long: '--entropy', example: 'binwalk -E blob.bin' }),
      cf('-C', 'Save extracted output in DIR', { short: '-C', long: '--directory', takesValue: true, argHint: 'DIR', example: 'binwalk -e -C out/ firmware.bin' }),
    ],
  },
  {
    name: 'steghide',
    category: 'forensics',
    summary: 'Inspect or extract hidden payloads embedded in JPEG, BMP, WAV, or AU.',
    acceptsTargetFile: true,
    examples: ['steghide info cover.jpg', 'steghide extract -sf cover.jpg -p ""'],
    flags: [
      cf('info', 'Display embedded file metadata for a carrier', { example: 'steghide info cover.jpg' }),
      cf('extract', 'Extract embedded payload from carrier', { example: 'steghide extract -sf cover.jpg -p ""' }),
      cf('-sf', 'Select stego file carrier', { takesValue: true, argHint: 'FILE', example: 'steghide extract -sf cover.jpg' }),
      cf('-p', 'Passphrase (use empty string for blank passphrase)', { short: '-p', takesValue: true, argHint: 'PASS', example: 'steghide extract -sf cover.jpg -p ""' }),
      cf('-xf', 'Output filename for extracted data', { takesValue: true, argHint: 'OUTFILE', example: 'steghide extract -sf cover.jpg -xf secret.txt' }),
    ],
  },
  {
    name: 'zsteg',
    category: 'forensics',
    summary: 'Detect LSB steganography and hidden bit-planes in PNG and BMP images.',
    acceptsTargetFile: true,
    examples: ['zsteg -a image.png', 'zsteg -E b1,rgb,lsb,xy image.png'],
    flags: [
      cf('-a', 'Try all known combinations (brute-force channels/orders)', { short: '-a', long: '--all', example: 'zsteg -a image.png' }),
      cf('-v', 'Run verbosely', { short: '-v', long: '--verbose', example: 'zsteg -v image.png' }),
      cf('-E', 'Extract specific payload specification', { short: '-E', long: '--extract', takesValue: true, argHint: 'SPEC', example: 'zsteg -E b1,rgb,lsb,xy image.png' }),
    ],
  },
  {
    name: 'pngcheck',
    category: 'forensics',
    summary: 'Verify PNG chunk structure, CRCs, and IHDR dimensions.',
    acceptsTargetFile: true,
    examples: ['pngcheck -v image.png', 'pngcheck -7 image.png'],
    flags: [
      cf('-v', 'Verbose chunk-by-chunk output', { short: '-v', example: 'pngcheck -v image.png' }),
      cf('-7', 'Print contents of tEXt chunks', { short: '-7', example: 'pngcheck -7 image.png' }),
      cf('-p', 'Print contents of PLTE/tRNS/hIST chunks', { short: '-p', example: 'pngcheck -p image.png' }),
    ],
  },
  {
    name: 'sqlite3',
    category: 'forensics',
    summary: 'Inspect schemas, tables, and rows inside SQLite 3 databases.',
    acceptsTargetFile: true,
    examples: ["sqlite3 -readonly db.sqlite '.schema'", "sqlite3 -readonly db.sqlite 'SELECT * FROM users;'"],
    flags: [
      cf('-readonly', 'Open database in read-only mode', { example: 'sqlite3 -readonly db.sqlite' }),
      cf('-header', 'Turn column headers on', { example: 'sqlite3 -header -column db.sqlite' }),
      cf('-column', 'Set output mode to aligned columns', { example: 'sqlite3 -column db.sqlite' }),
      cf('-csv', 'Set output mode to CSV', { example: 'sqlite3 -csv db.sqlite' }),
      cf('-cmd', 'Run SQL or dot-command before reading stdin', { takesValue: true, argHint: 'COMMAND', example: "sqlite3 db.sqlite -cmd '.tables'" }),
    ],
  },
  {
    name: 'fls',
    category: 'forensics',
    summary: 'List files, directories, and deleted entries in disk images (Sleuth Kit).',
    acceptsTargetFile: true,
    examples: ['fls -r -p disk.img', 'fls -d -r disk.img'],
    flags: [
      cf('-r', 'Recursively display directories', { short: '-r', example: 'fls -r -p disk.img' }),
      cf('-p', 'Display full path for each file', { short: '-p', example: 'fls -r -p disk.img' }),
      cf('-d', 'Display deleted entries only', { short: '-d', example: 'fls -d disk.img' }),
      cf('-o', 'Sector offset where filesystem starts', { short: '-o', takesValue: true, argHint: 'OFFSET', example: 'fls -o 2048 -r -p disk.img' }),
    ],
  },
  {
    name: 'icat',
    category: 'forensics',
    summary: 'Extract a file by inode number from a disk image (Sleuth Kit).',
    acceptsTargetFile: true,
    examples: ['icat -o 2048 disk.img 12'],
    flags: [
      cf('-o', 'Sector offset where filesystem starts', { short: '-o', takesValue: true, argHint: 'OFFSET', example: 'icat -o 2048 disk.img 12' }),
      cf('-r', 'Use file recovery techniques on deleted inodes', { short: '-r', example: 'icat -r disk.img 12' }),
    ],
  },
  {
    name: 'pdfinfo',
    category: 'forensics',
    summary: 'Show PDF document metadata, page count, encryption, and creator.',
    acceptsTargetFile: true,
    examples: ['pdfinfo doc.pdf', 'pdfinfo -meta doc.pdf'],
    flags: [
      cf('-meta', 'Print document-level XMP metadata XML', { example: 'pdfinfo -meta doc.pdf' }),
      cf('-js', 'Print all embedded JavaScript in the PDF', { example: 'pdfinfo -js doc.pdf' }),
    ],
  },
  {
    name: 'pdftotext',
    category: 'forensics',
    summary: 'Extract text layers from PDF files while preserving layout.',
    acceptsTargetFile: true,
    examples: ['pdftotext -layout doc.pdf -'],
    flags: [
      cf('-layout', 'Maintain original physical text layout', { example: 'pdftotext -layout doc.pdf -' }),
      cf('-raw', 'Keep text in content stream order (reveals hidden layers)', { example: 'pdftotext -raw doc.pdf -' }),
      cf('-upw', 'Provide user password for encrypted PDFs', { takesValue: true, argHint: 'PASSWORD', example: 'pdftotext -upw secret doc.pdf -' }),
    ],
  },
  {
    name: 'qpdf',
    category: 'forensics',
    summary: 'Uncompress PDF object streams and inspect raw structure.',
    acceptsTargetFile: true,
    examples: ['qpdf --qdf --object-streams=disable in.pdf out.pdf'],
    flags: [
      cf('--qdf', 'Normalize PDF into human-editable QDF format', { long: '--qdf', example: 'qpdf --qdf in.pdf out.pdf' }),
      cf('--stream-data=uncompress', 'Decompress all stream objects', { example: 'qpdf --stream-data=uncompress in.pdf out.pdf' }),
      cf('--object-streams=disable', 'Expand compressed object streams', { example: 'qpdf --object-streams=disable in.pdf out.pdf' }),
      cf('--password=', 'Decrypt password-protected PDF', { takesValue: true, attachWithEquals: true, argHint: 'PASS', example: 'qpdf --password=secret --decrypt in.pdf out.pdf' }),
    ],
  },

  // Network, Web & Crypto
  {
    name: 'tshark',
    category: 'network',
    summary: 'Filter packet captures, extract fields, and follow TCP/HTTP streams.',
    acceptsTargetFile: true,
    targetArgPrefix: '-r',
    examples: ['tshark -r cap.pcap -Y "http.request" -T fields -e http.host -e http.request.uri'],
    flags: [
      cf('-r', 'Read packet data from PCAP file', { short: '-r', takesValue: true, argHint: 'INFILE', example: 'tshark -r capture.pcap' }),
      cf('-Y', 'Wireshark display filter expression', { short: '-Y', takesValue: true, argHint: 'FILTER', example: 'tshark -r cap.pcap -Y "dns || http"' }),
      cf('-T', 'Output format (fields, json, text, pdml)', { short: '-T', takesValue: true, argHint: 'FORMAT', example: 'tshark -r cap.pcap -T fields' }),
      cf('-e', 'Field to print when -T fields is selected', { short: '-e', takesValue: true, argHint: 'FIELD', example: 'tshark -r cap.pcap -T fields -e dns.qry.name' }),
      cf('-z', 'Statistics / stream follow (e.g. follow,tcp,ascii,0)', { short: '-z', takesValue: true, argHint: 'STAT', example: 'tshark -r cap.pcap -q -z follow,tcp,ascii,0' }),
      cf('-q', 'Quiet packet listing (useful with -z stats)', { short: '-q', example: 'tshark -r cap.pcap -q -z io,phs' }),
      cf('-n', 'Disable name resolution for faster parsing', { short: '-n', example: 'tshark -n -r cap.pcap' }),
      cf('-c', 'Stop after reading N packets', { short: '-c', takesValue: true, argHint: 'COUNT', example: 'tshark -c 50 -r cap.pcap' }),
    ],
  },
  {
    name: 'tcpdump',
    category: 'network',
    summary: 'Inspect PCAP packets with BPF filters and ASCII/hex payloads.',
    acceptsTargetFile: true,
    targetArgPrefix: '-r',
    examples: ['tcpdump -nn -A -r capture.pcap'],
    flags: [
      cf('-r', 'Read packets from PCAP file', { short: '-r', takesValue: true, argHint: 'FILE', example: 'tcpdump -r cap.pcap' }),
      cf('-nn', 'Do not resolve hostnames or port names', { example: 'tcpdump -nn -r cap.pcap' }),
      cf('-A', 'Print each packet in ASCII', { short: '-A', example: 'tcpdump -A -r cap.pcap' }),
      cf('-X', 'Print packet data in hex and ASCII', { short: '-X', example: 'tcpdump -X -r cap.pcap' }),
      cf('-c', 'Exit after reading COUNT packets', { short: '-c', takesValue: true, argHint: 'COUNT', example: 'tcpdump -c 20 -r cap.pcap' }),
    ],
  },
  {
    name: 'curl',
    category: 'network',
    summary: 'Send HTTP/HTTPS requests, custom headers, cookies, and form payloads.',
    acceptsTargetFile: false,
    examples: ["curl --noproxy '*' -sS -i http://127.0.0.1:8080/"],
    flags: [
      cf('-X', 'HTTP request method (GET, POST, PUT)', { short: '-X', long: '--request', takesValue: true, argHint: 'METHOD', example: 'curl -X POST http://127.0.0.1:8080/' }),
      cf('-H', 'Pass custom header line to server', { short: '-H', long: '--header', takesValue: true, argHint: 'HEADER', example: 'curl -H "Authorization: Bearer tok"' }),
      cf('-d', 'Send POST body data', { short: '-d', long: '--data', takesValue: true, argHint: 'DATA', example: 'curl -d "user=admin" http://127.0.0.1:8080/' }),
      cf('-b', 'Send cookies string or cookie file', { short: '-b', long: '--cookie', takesValue: true, argHint: 'COOKIE', example: 'curl -b "session=abc" http://127.0.0.1:8080/' }),
      cf('-i', 'Include response headers in output', { short: '-i', long: '--include', example: 'curl -i http://127.0.0.1:8080/' }),
      cf('-L', 'Follow HTTP redirects', { short: '-L', long: '--location', example: 'curl -L http://127.0.0.1:8080/' }),
      cf('-s', 'Silent mode (hide progress meter)', { short: '-s', long: '--silent', example: 'curl -sS http://127.0.0.1:8080/' }),
      cf('-k', 'Allow insecure TLS connections', { short: '-k', long: '--insecure', example: 'curl -k https://127.0.0.1:8443/' }),
      cf('--noproxy', 'Comma-separated list of hosts bypassing proxy', { long: '--noproxy', takesValue: true, argHint: 'HOSTS', example: "curl --noproxy '*' http://127.0.0.1:8080/" }),
    ],
  },
  {
    name: 'nc',
    category: 'network',
    summary: 'Raw TCP/UDP socket client and listener for service banners and challenges.',
    acceptsTargetFile: false,
    examples: ['nc 127.0.0.1 1337', 'nc -lvnp 4444'],
    flags: [
      cf('-l', 'Listen mode for incoming connections', { short: '-l', long: '--listen', example: 'nc -lvnp 4444' }),
      cf('-v', 'Verbose connection output', { short: '-v', long: '--verbose', example: 'nc -v 127.0.0.1 1337' }),
      cf('-n', 'Numeric-only IP addresses, no DNS', { short: '-n', long: '--nodns', example: 'nc -n 127.0.0.1 1337' }),
      cf('-p', 'Specify source or listening port', { short: '-p', long: '--source-port', takesValue: true, argHint: 'PORT', example: 'nc -lvnp 4444' }),
      cf('-u', 'Use UDP instead of TCP', { short: '-u', long: '--udp', example: 'nc -u 127.0.0.1 5353' }),
    ],
  },
  {
    name: 'openssl',
    category: 'network',
    summary: 'Inspect RSA keys, X.509 certificates, TLS endpoints, and symmetric ciphers.',
    acceptsTargetFile: false,
    examples: ['openssl rsa -in key.pem -text -noout', 'openssl s_client -connect 127.0.0.1:4433'],
    flags: [
      cf('s_client', 'Connect to a TLS/SSL server and dump certificate chain', { example: 'openssl s_client -connect host:443' }),
      cf('rsa', 'Inspect or convert RSA keys', { example: 'openssl rsa -pubin -in pub.pem -text -noout' }),
      cf('x509', 'Inspect X.509 certificate details', { example: 'openssl x509 -in cert.pem -text -noout' }),
      cf('enc', 'Symmetric encryption or decryption', { example: 'openssl enc -aes-256-cbc -d -in enc.bin -out plain.txt' }),
      cf('-in', 'Input file path', { takesValue: true, argHint: 'FILE', example: 'openssl x509 -in cert.pem -noout -text' }),
      cf('-text', 'Print decoded key or certificate text', { example: 'openssl x509 -in cert.pem -text -noout' }),
      cf('-noout', 'Do not print encoded PEM output', { example: 'openssl rsa -in key.pem -text -noout' }),
      cf('-connect', 'Host and port for s_client', { takesValue: true, argHint: 'HOST:PORT', example: 'openssl s_client -connect 127.0.0.1:443' }),
    ],
  },
  {
    name: 'ssh',
    category: 'network',
    summary: 'Connect to remote CTF challenges or Bandit levels with keys or custom ports.',
    acceptsTargetFile: false,
    examples: ['ssh -i id_rsa -p 2220 bandit0@bandit.labs.overthewire.org'],
    flags: [
      cf('-i', 'Identity file (private key)', { short: '-i', takesValue: true, argHint: 'KEYFILE', example: 'ssh -i sshkey.private user@host' }),
      cf('-p', 'Port to connect to on remote host', { short: '-p', takesValue: true, argHint: 'PORT', example: 'ssh -p 2220 user@host' }),
      cf('-L', 'Local port forward bind:host:hostport', { short: '-L', takesValue: true, argHint: 'FORWARD', example: 'ssh -L 8080:127.0.0.1:80 user@host' }),
      cf('-t', 'Force pseudo-terminal allocation', { short: '-t', example: 'ssh -t user@host bash' }),
    ],
  },
  {
    name: 'python3',
    category: 'network',
    summary: 'Run quick inline Python one-liners for byte math, XOR, or HTTP.',
    acceptsTargetFile: false,
    examples: ["python3 -c \"print(bytes.fromhex('666c6167').decode())\""],
    flags: [
      cf('-c', 'Execute Python program passed as string', { short: '-c', takesValue: true, argHint: 'CODE', example: "python3 -c 'print(0x41)'" }),
      cf('-m', 'Run library module as script (e.g. http.server)', { short: '-m', takesValue: true, argHint: 'MODULE', example: 'python3 -m http.server 8000' }),
    ],
  },
  {
    name: 'john',
    category: 'network',
    summary: 'Offline password and hash cracker (John the Ripper).',
    acceptsTargetFile: true,
    examples: ['john --wordlist=rockyou.txt hashes.txt', 'john --show hashes.txt'],
    flags: [
      cf('--wordlist=', 'Path to wordlist file', { long: '--wordlist', takesValue: true, attachWithEquals: true, argHint: 'FILE', example: 'john --wordlist=words.txt hash.txt' }),
      cf('--format=', 'Force specific hash format (e.g. Raw-MD5, Raw-SHA256)', { long: '--format', takesValue: true, attachWithEquals: true, argHint: 'FMT', example: 'john --format=Raw-MD5 hash.txt' }),
      cf('--show', 'Display cracked passwords for hash file', { long: '--show', example: 'john --show hash.txt' }),
    ],
  },

  // Binary & Reversing
  {
    name: 'readelf',
    category: 'binary',
    summary: 'Inspect ELF headers, program segments, sections, symbols, and dynamic entries.',
    acceptsTargetFile: true,
    examples: ['readelf -hS binary', 'readelf -s binary | grep flag'],
    flags: [
      cf('-h', 'Display the ELF file header', { short: '-h', long: '--file-header', example: 'readelf -h binary' }),
      cf('-S', 'Display section headers', { short: '-S', long: '--section-headers', example: 'readelf -S binary' }),
      cf('-s', 'Display symbol tables', { short: '-s', long: '--syms', example: 'readelf -s binary' }),
      cf('-d', 'Display the dynamic section (needed libraries)', { short: '-d', long: '--dynamic', example: 'readelf -d binary' }),
      cf('-a', 'Display all ELF headers and tables', { short: '-a', long: '--all', example: 'readelf -a binary' }),
    ],
  },
  {
    name: 'objdump',
    category: 'binary',
    summary: 'Disassemble machine code sections and inspect ELF/PE headers.',
    acceptsTargetFile: true,
    examples: ['objdump -d -M intel binary', 'objdump -s -j .rodata binary'],
    flags: [
      cf('-d', 'Disassemble executable sections', { short: '-d', long: '--disassemble', example: 'objdump -d -M intel binary' }),
      cf('-M', 'Disassembler option (e.g. intel)', { short: '-M', long: '--disassembler-options', takesValue: true, argHint: 'OPT', example: 'objdump -d -M intel binary' }),
      cf('-s', 'Display full contents of sections', { short: '-s', long: '--full-contents', example: 'objdump -s -j .rodata binary' }),
      cf('-j', 'Restrict output to a specific section', { short: '-j', long: '--section', takesValue: true, argHint: 'SECTION', example: 'objdump -s -j .data binary' }),
      cf('-T', 'Display dynamic symbol table', { short: '-T', long: '--dynamic-syms', example: 'objdump -T binary' }),
    ],
  },
  {
    name: 'nm',
    category: 'binary',
    summary: 'List symbols from object files or ELF binaries.',
    acceptsTargetFile: true,
    examples: ['nm -C binary', 'nm -D binary'],
    flags: [
      cf('-D', 'Display dynamic symbols (useful on stripped ELFs)', { short: '-D', long: '--dynamic', example: 'nm -D binary' }),
      cf('-C', 'Demangle C++ / Rust symbol names', { short: '-C', long: '--demangle', example: 'nm -C binary' }),
      cf('-n', 'Sort symbols numerically by address', { short: '-n', long: '--numeric-sort', example: 'nm -n binary' }),
    ],
  },
  {
    name: 'upx',
    category: 'binary',
    summary: 'Test or decompress UPX-packed ELF and PE executables.',
    acceptsTargetFile: true,
    examples: ['upx -t packed.bin', 'upx -d packed.bin -o unpacked.bin'],
    flags: [
      cf('-d', 'Decompress UPX-packed executable', { short: '-d', example: 'upx -d packed.bin -o unpacked.bin' }),
      cf('-t', 'Test compressed file integrity', { short: '-t', example: 'upx -t packed.bin' }),
      cf('-l', 'List compressed executable details', { short: '-l', example: 'upx -l packed.bin' }),
      cf('-o', 'Write output to FILE', { short: '-o', takesValue: true, argHint: 'FILE', example: 'upx -d packed.bin -o unpacked.bin' }),
    ],
  },
  {
    name: 'ldd',
    category: 'binary',
    summary: 'Print shared object library dependencies of an ELF binary.',
    acceptsTargetFile: true,
    examples: ['ldd ./challenge'],
    flags: [
      cf('-v', 'Print all version information', { short: '-v', long: '--verbose', example: 'ldd -v ./challenge' }),
    ],
  },
];

export const COMMAND_CATALOG_MAP = new Map<string, CatalogCommand>(
  COMMAND_CATALOG.map((cmd) => [cmd.name, cmd]),
);

export function getCatalogCommand(name: string): CatalogCommand | undefined {
  return COMMAND_CATALOG_MAP.get(name.trim());
}

export function mergeCuratedAndLiveFlags(
  curated: CuratedFlagDef[],
  live: ParsedHelpFlag[],
): CuratedFlagDef[] {
  const merged: CuratedFlagDef[] = curated.map((item) => ({ ...item }));
  const seenTokens = new Set<string>();

  for (const item of merged) {
    seenTokens.add(item.flag);
    if (item.short) seenTokens.add(item.short);
    if (item.long) seenTokens.add(item.long);
  }

  for (const liveFlag of live) {
    const tokens = [liveFlag.flag, liveFlag.short, liveFlag.long].filter(
      (v): v is string => Boolean(v),
    );
    const matchingCurated = merged.find((c) =>
      tokens.some((t) => t === c.flag || t === c.short || t === c.long),
    );
    if (matchingCurated) {
      if (!matchingCurated.short && liveFlag.short) matchingCurated.short = liveFlag.short;
      if (!matchingCurated.long && liveFlag.long) matchingCurated.long = liveFlag.long;
      if (!matchingCurated.argHint && liveFlag.argHint) matchingCurated.argHint = liveFlag.argHint;
      continue;
    }

    if (tokens.some((t) => seenTokens.has(t))) continue;
    for (const t of tokens) seenTokens.add(t);
    merged.push({
      ...liveFlag,
      source: 'live',
    });
  }

  return merged;
}
