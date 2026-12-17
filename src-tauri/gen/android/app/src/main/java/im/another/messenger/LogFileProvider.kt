package im.another.messenger

import androidx.core.content.FileProvider

/**
 * The exported log's content:// URIs (LogExport), on an authority of its own
 * and limited to cache/logs by res/xml/log_paths.xml: the log's readers are
 * given no more than the one file. (The Tauri template's provider over the
 * whole cache and external storage is not in the manifest.)
 */
class LogFileProvider : FileProvider()
