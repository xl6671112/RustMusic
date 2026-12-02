#pragma once
#include <windows.h>
#include "protocol.h"

inline bool studio_one_connection_alive(HANDLE process, HANDLE thread) {
    return process && thread &&
        WaitForSingleObject(process, 0) == WAIT_TIMEOUT &&
        WaitForSingleObject(thread, 0) == WAIT_TIMEOUT;
}

inline uint64_t studio_one_creation_time(HANDLE handle, bool process) {
    FILETIME created{}, exited{}, kernel{}, user{};
    if (!(process ? GetProcessTimes(handle, &created, &exited, &kernel, &user) :
        GetThreadTimes(handle, &created, &exited, &kernel, &user))) return 0;
    return (uint64_t(created.dwHighDateTime) << 32) | created.dwLowDateTime;
}

inline bool studio_one_instance_alive(HANDLE handle, uint64_t created, bool process) {
    const auto actual = studio_one_creation_time(handle, process);
    if (created && actual && created != actual) return false;
    return WaitForSingleObject(handle, 0) != WAIT_OBJECT_0;
}

inline bool studio_one_owner_alive(DWORD pid, uint64_t created) {
    if (!pid) return false;
    HANDLE process = OpenProcess(SYNCHRONIZE | PROCESS_QUERY_LIMITED_INFORMATION, FALSE, pid);
    if (!process) return GetLastError() != ERROR_INVALID_PARAMETER;
    const auto alive = studio_one_instance_alive(process, created, true);
    CloseHandle(process);
    return alive;
}

inline bool studio_one_target_alive(DWORD tid, DWORD pid, uint64_t created) {
    if (!tid) return false;
    HANDLE thread = OpenThread(SYNCHRONIZE | THREAD_QUERY_LIMITED_INFORMATION, FALSE, tid);
    if (!thread) return GetLastError() != ERROR_INVALID_PARAMETER;
    const auto owner = GetProcessIdOfThread(thread);
    const auto alive = !owner || (owner == pid && studio_one_instance_alive(thread, created, false));
    CloseHandle(thread);
    return alive;
}

inline bool studio_one_can_reclaim(const SoShared& shared, DWORD host_pid) {
    return !studio_one_owner_alive(shared.controller_pid, shared.controller_created) &&
        !studio_one_target_alive(shared.target_thread, host_pid, shared.target_thread_created);
}

inline bool studio_one_wait_reply(SoShared* shared, LONG sequence, HANDLE process,
    HANDLE thread, DWORD timeout_ms = 1500) {
    const auto until = GetTickCount64() + timeout_ms;
    do {
        if (InterlockedCompareExchange(&shared->response, 0, 0) == sequence) return true;
        if (!studio_one_connection_alive(process, thread)) return false;
        Sleep(10);
    } while (GetTickCount64() < until);
    return InterlockedCompareExchange(&shared->response, 0, 0) == sequence;
}

inline unsigned studio_one_window_rank(bool owned, bool tool, bool app, bool resizable,
    bool host_title) {
    return (!owned ? 16 : 0) + (!tool ? 8 : 0) + (app ? 4 : 0) +
        (resizable ? 2 : 0) + (host_title ? 1 : 0);
}
