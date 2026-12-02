#include "bridge.cpp"
#include <cassert>
#include <cstdio>
#include <thread>

int main(int argc, char**) {
    if (argc > 1) return 0;
    const auto main_window = studio_one_window_rank(false, false, false, true, true);
    assert(main_window > studio_one_window_rank(true, false, true, true, true));
    assert(main_window > studio_one_window_rank(false, true, true, true, true));
    assert(main_window > studio_one_window_rank(false, false, false, false, false));

    HANDLE process = CreateEventW(nullptr, TRUE, FALSE, nullptr);
    HANDLE thread = CreateEventW(nullptr, TRUE, FALSE, nullptr);
    assert(process && thread);
    assert(studio_one_connection_alive(process, thread));
    SoShared shared{};
    shared.request = 1;
    shared.operation = SO_WRITE_VOLUME;
    shared.token = 9;
    shared.value = 0.4;
    LocalConnection connection{nullptr, process, thread, &shared, nullptr};
    std::thread host([&] {
        Sleep(60);
        // A delayed host must finish the original write before a reconnect can read.
        assert(shared.operation == SO_WRITE_VOLUME && shared.token == 9 && shared.value == 0.4);
        InterlockedExchange(&shared.response, 1);
        const auto until = GetTickCount64() + 1000;
        while (InterlockedCompareExchange(&shared.request, 0, 0) != 2 && GetTickCount64() < until)
            Sleep(1);
        assert(InterlockedCompareExchange(&shared.request, 0, 0) == 2);
        assert(shared.operation == SO_READ && shared.token == 0);
        shared.reply.channel_count = 3;
        InterlockedExchange(&shared.response, 2);
    });
    SoReply reply{};
    assert(exchange(connection, SO_READ, 0, 0, &reply));
    host.join();
    assert(reply.channel_count == 3);

    shared.request = 3;
    shared.operation = SO_WRITE_MUTE;
    shared.value = 1;
    assert(!exchange(connection, SO_READ, 0, 0, &reply));
    assert(shared.request == 3 && shared.operation == SO_WRITE_MUTE && shared.value == 1);

    SetEvent(thread);
    assert(!studio_one_connection_alive(process, thread));
    assert(!studio_one_wait_reply(&shared, 3, process, thread, 100));
    ResetEvent(thread);
    SetEvent(process);
    assert(!studio_one_connection_alive(process, thread));
    assert(!studio_one_wait_reply(&shared, 3, process, thread, 100));
    CloseHandle(thread);
    CloseHandle(process);

    wchar_t executable[32768]{};
    assert(GetModuleFileNameW(nullptr, executable, 32768));
    const auto arguments = std::wstring(L"\"") + executable + L"\" --owner-child";
    std::vector<wchar_t> command(arguments.begin(), arguments.end());
    command.push_back(0);
    STARTUPINFOW startup{sizeof(STARTUPINFOW)};
    PROCESS_INFORMATION child{};
    assert(CreateProcessW(executable, command.data(), nullptr, nullptr, FALSE, CREATE_NO_WINDOW,
        nullptr, nullptr, &startup, &child));
    const auto child_created = studio_one_creation_time(child.hProcess, true);
    assert(child_created && WaitForSingleObject(child.hProcess, 5000) == WAIT_OBJECT_0);
    assert(!studio_one_owner_alive(child.dwProcessId, child_created));
    HANDLE finish = CreateEventW(nullptr, TRUE, FALSE, nullptr);
    DWORD target_id = 0;
    HANDLE target = CreateThread(nullptr, 0, [](LPVOID event) -> DWORD {
        WaitForSingleObject(static_cast<HANDLE>(event), 5000);
        return 0;
    }, finish, 0, &target_id);
    assert(finish && target);
    shared.controller_pid = child.dwProcessId;
    shared.controller_created = child_created;
    shared.target_thread = target_id;
    shared.target_thread_created = studio_one_creation_time(target, false);
    // A dead controller must not steal a live host thread from its old timer.
    assert(!studio_one_can_reclaim(shared, GetCurrentProcessId()));
    SetEvent(finish);
    assert(WaitForSingleObject(target, 1000) == WAIT_OBJECT_0);
    assert(studio_one_can_reclaim(shared, GetCurrentProcessId()));
    shared.controller_pid = GetCurrentProcessId();
    shared.controller_created = studio_one_creation_time(GetCurrentProcess(), true);
    assert(!studio_one_can_reclaim(shared, GetCurrentProcessId()));
    assert(!studio_one_owner_alive(GetCurrentProcessId(), shared.controller_created + 1));
    CloseHandle(target);
    CloseHandle(finish);
    CloseHandle(child.hThread);
    CloseHandle(child.hProcess);

    wchar_t mapping_name[128]{};
    swprintf_s(mapping_name, L"Local\\RustMusicStudioOneNativeTest-%lu-%llu",
        GetCurrentProcessId(), GetTickCount64());
    HANDLE mapping = CreateFileMappingW(INVALID_HANDLE_VALUE, nullptr, PAGE_READWRITE, 0,
        sizeof(SoShared), mapping_name);
    HANDLE retained_mapping = OpenFileMappingW(FILE_MAP_ALL_ACCESS, FALSE, mapping_name);
    auto mapped = static_cast<SoShared*>(MapViewOfFile(mapping, FILE_MAP_ALL_ACCESS, 0, 0, sizeof(SoShared)));
    auto retained = static_cast<SoShared*>(MapViewOfFile(retained_mapping, FILE_MAP_ALL_ACCESS, 0, 0, sizeof(SoShared)));
    HANDLE exited_thread = CreateThread(nullptr, 0, [](LPVOID) -> DWORD { return 0; }, nullptr, 0, nullptr);
    assert(mapping && retained_mapping && mapped && retained && exited_thread);
    assert(WaitForSingleObject(exited_thread, 1000) == WAIT_OBJECT_0);
    *mapped = {};
    mapped->controller_pid = GetCurrentProcessId();
    mapped->request = 7;
    mapped->response = 6;
    mapped->operation = SO_WRITE_MUTE;
    mapped->token = 99;
    mapped->value = 1;
    mapped->target_thread = GetThreadId(exited_thread);
    mapped->target_thread_created = studio_one_creation_time(exited_thread, false);
    LocalConnection retired{mapping, OpenProcess(SYNCHRONIZE, FALSE, GetCurrentProcessId()),
        exited_thread, mapped, nullptr};
    assert(retired.process && close_connection(retired));
    // Retain the old thread's mapping view while a new connection opens the same name.
    HANDLE reopened = CreateFileMappingW(INVALID_HANDLE_VALUE, nullptr, PAGE_READWRITE, 0,
        sizeof(SoShared), mapping_name);
    assert(reopened && GetLastError() == ERROR_ALREADY_EXISTS);
    auto recovered = static_cast<SoShared*>(MapViewOfFile(reopened, FILE_MAP_ALL_ACCESS, 0, 0, sizeof(SoShared)));
    assert(recovered && !recovered->controller_pid && !recovered->request && !recovered->response &&
        recovered->operation == SO_READ && !recovered->token && recovered->value == 0 &&
        !recovered->target_thread && !recovered->target_thread_created);
    UnmapViewOfFile(recovered);
    CloseHandle(reopened);
    UnmapViewOfFile(retained);
    CloseHandle(retained_mapping);

    SharedClaimLock claim;
    claim.handle = CreateMutexW(nullptr, FALSE, nullptr);
    assert(claim.handle && WaitForSingleObject(claim.handle, 0) == WAIT_OBJECT_0);
    claim.locked = true;
    std::thread contender([&] { assert(WaitForSingleObject(claim.handle, 0) == WAIT_TIMEOUT); });
    contender.join();
    std::puts("Studio One native: main-window priority, delayed-request recovery, in-flight write preservation, dead-target checks, safe abandoned-owner reclamation, retained mapping cleanup and serialized ownership claims passed (14 checks). No DAW was launched or controlled.");
}
