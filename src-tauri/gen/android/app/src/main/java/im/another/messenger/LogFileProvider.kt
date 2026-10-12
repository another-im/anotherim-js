package im.another.messenger

import androidx.core.content.FileProvider

/**
 * The exported log's content:// URIs (LogExport), on an authority of its own
 * and limited to cache/logs by res/xml/log_paths.xml: the Tauri template's
 * provider beside it serves the whole cache and external storage, and the
 * log's readers are to be given no more than the one file.
 */
class LogFileProvider : FileProvider()
