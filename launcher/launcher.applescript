-- The ACU Int'l Books launcher (#78, 78c).
-- install.sh builds it on the Mac with osacompile, so it never arrives quarantined.
-- It runs the current release's launch script and waits for it: the script returns once the page is open (the
-- server keeps running on its own). If the script fails, its message shows here.
-- The script logs to ~/Library/Application Support/ACU Intl Books/logs/launch.log.

set appHome to (POSIX path of (path to application support folder from user domain)) & "ACU Intl Books"
set launchScript to appHome & "/current/launcher/launch.sh"

try
	do shell script "/bin/bash " & quoted form of launchScript
on error errorMessage
	display alert "ACU Int'l Books didn't open" message errorMessage as critical
end try
