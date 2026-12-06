#include <libsmbclient.h>
#include <errno.h>
#include <fcntl.h>
#include <stdio.h>
#include <string.h>
#include <unistd.h>

struct nexo_credentials {
    const char *domain;
    const char *user;
    const char *password;
};

typedef int (*entry_fn)(void *, const char *, int, uint64_t, int64_t);
typedef void (*progress_fn)(void *, uint64_t);

static void authenticate(SMBCCTX *context, const char *server, const char *share,
                         char *domain, int domain_len, char *user, int user_len,
                         char *password, int password_len) {
    (void)server;
    (void)share;
    const struct nexo_credentials *auth = smbc_getOptionUserData(context);
    if (domain_len > 0) snprintf(domain, domain_len, "%s", auth->domain);
    if (user_len > 0) snprintf(user, user_len, "%s", auth->user);
    if (password_len > 0) snprintf(password, password_len, "%s", auth->password);
}

static void discard_log(void *private_data, int level, const char *message) {
    (void)private_data;
    (void)level;
    (void)message;
}

SMBCCTX *nexo_smb_connect(uint16_t port, const char *config, struct nexo_credentials *auth) {
    SMBCCTX *context = smbc_new_context();
    if (!context) return NULL;
    smbc_setDebug(context, 0);
    smbc_setLogCallback(context, NULL, discard_log);
    smbc_setTimeout(context, 8000);
    smbc_setPort(context, port);
    smbc_setOptionUseKerberos(context, 0);
    smbc_setOptionUseCCache(context, 0);
    smbc_setOptionNoAutoAnonymousLogin(context, 1);
    smbc_setOptionUserData(context, auth);
    smbc_setFunctionAuthDataWithContext(context, authenticate);
    if (smbc_init_context(context) &&
        smbc_setConfiguration(context, config) == 0 &&
        smbc_setOptionProtocols(context, "SMB2_02", "SMB3")) {
        return context;
    }
    smbc_free_context(context, 1);
    return NULL;
}

void nexo_smb_disconnect(SMBCCTX *context) {
    smbc_free_context(context, 1);
}

int nexo_smb_list(SMBCCTX *context, const char *url, entry_fn add, void *entries) {
    SMBCFILE *directory = smbc_getFunctionOpendir(context)(context, url);
    if (!directory) return errno;
    int error = 0;
    for (;;) {
        errno = 0;
        const struct libsmb_file_info *entry = smbc_getFunctionReaddirPlus(context)(context, directory);
        if (!entry) {
            error = errno;
            break;
        }
        // DOS directory attribute 0x10. The other attributes can be combined with it.
        if (!add(entries, entry->name, (entry->attrs & 0x10) != 0,
                 entry->size, entry->mtime_ts.tv_sec)) {
            error = EOVERFLOW;
            break;
        }
    }
    if (smbc_getFunctionClosedir(context)(context, directory) < 0 && !error) error = errno;
    return error;
}

int nexo_smb_mkdir(SMBCCTX *context, const char *url) {
    return smbc_getFunctionMkdir(context)(context, url, 0777) < 0 ? errno : 0;
}

static int write_all(SMBCCTX *context, SMBCFILE *remote, int local, int upload,
                     const char *buffer, size_t count) {
    while (count > 0) {
        ssize_t size = upload
            ? smbc_getFunctionWrite(context)(context, remote, buffer, count)
            : write(local, buffer, count);
        if (size < 0 && errno == EINTR) continue;
        if (size <= 0) return size == 0 ? EIO : errno;
        buffer += size;
        count -= (size_t)size;
    }
    return 0;
}

int nexo_smb_transfer(SMBCCTX *context, const char *url, int local, int upload,
                      progress_fn progress, void *progress_data) {
    int flags = upload ? O_WRONLY | O_CREAT | O_EXCL : O_RDONLY;
    SMBCFILE *remote = smbc_getFunctionOpen(context)(context, url, flags, 0666);
    if (!remote) return errno;
    char buffer[128 * 1024];
    uint64_t total = 0;
    int error = 0;
    for (;;) {
        ssize_t count = upload
            ? read(local, buffer, sizeof(buffer))
            : smbc_getFunctionRead(context)(context, remote, buffer, sizeof(buffer));
        if (count < 0 && errno == EINTR) continue;
        if (count <= 0) {
            error = count < 0 ? errno : 0;
            break;
        }
        error = write_all(context, remote, local, upload, buffer, (size_t)count);
        if (error) break;
        total += (uint64_t)count;
        progress(progress_data, total);
    }
    if (smbc_getFunctionClose(context)(context, remote) < 0 && !error) error = errno;
    if (error && upload) smbc_getFunctionUnlink(context)(context, url);
    return error;
}
