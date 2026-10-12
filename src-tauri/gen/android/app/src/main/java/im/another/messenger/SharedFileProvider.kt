package im.another.messenger

import androidx.core.content.FileProvider

/**
 * A shared attachment's content:// URI (Share in the media viewer and the
 * bubble menu, FileHandout.toShared), on an authority of its own and limited
 * to cache/shared by res/xml/shared_paths.xml, as LogFileProvider is to the
 * log: the app it goes to is given that one file and nothing else.
 */
class SharedFileProvider : FileProvider()
