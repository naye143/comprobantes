Set sh = CreateObject("WScript.Shell")
carpeta = CreateObject("Scripting.FileSystemObject").GetParentFolderName(WScript.ScriptFullName)
sh.CurrentDirectory = carpeta
' Arranca el programa de comprobantes escondido (sin ventana negra)
sh.Run "cmd /c node index.js", 0, False
