find_package(Qt6 6.6 REQUIRED COMPONENTS Widgets Sql Concurrent Test)
find_package(nlohmann_json CONFIG REQUIRED)

qt_standard_project_setup(REQUIRES 6.6)

add_library(gramsleuth_ui STATIC
    src/app/MainWindow.cpp
    src/app/MainWindow.h
)
target_include_directories(gramsleuth_ui PUBLIC ${CMAKE_CURRENT_SOURCE_DIR}/src)
target_link_libraries(gramsleuth_ui PUBLIC Qt6::Widgets)
target_compile_features(gramsleuth_ui PUBLIC cxx_std_20)

add_library(gramsleuth_db STATIC
    src/db/BulkImporter.cpp
    src/db/BulkImporter.h
    src/db/ConnectionManager.cpp
    src/db/ConnectionManager.h
    src/db/DataService.cpp
    src/db/DataService.h
    src/db/ImportTypes.h
    src/db/ImportQueue.cpp
    src/db/ImportQueue.h
    src/db/PostgresProvider.cpp
    src/db/PostgresProvider.h
    src/db/PostgresImporter.cpp
    src/db/PostgresImporter.h
    src/db/Repositories/GraphRepository.cpp
    src/db/Repositories/GraphRepository.h
    src/db/Repositories/RelationshipRepository.cpp
    src/db/Repositories/RelationshipRepository.h
    src/db/Repositories/RepositoryUtils.cpp
    src/db/Repositories/RepositoryUtils.h
    src/db/Repositories/UserRepository.cpp
    src/db/Repositories/UserRepository.h
    src/db/SqliteProvider.cpp
    src/db/SqliteProvider.h
    src/db/Transfer.cpp
    src/db/Transfer.h
    src/db/SqliteImporter.cpp
    src/db/SqliteImporter.h
    src/db/Validator.cpp
    src/db/Validator.h
)
target_include_directories(gramsleuth_db PUBLIC ${CMAKE_CURRENT_SOURCE_DIR}/src)
target_link_libraries(gramsleuth_db PUBLIC Qt6::Core Qt6::Sql Qt6::Concurrent nlohmann_json::nlohmann_json)
target_compile_features(gramsleuth_db PUBLIC cxx_std_20)
qt_add_resources(gramsleuth_db "gramsleuth_db_resources"
    PREFIX "/gramsleuth/db"
    BASE "src/db/migrations"
    FILES
        "src/db/migrations/001_initial.sql"
        "src/db/migrations/001_initial_postgresql.sql"
)

qt_add_executable(Gramsleuth WIN32 src/app/main.cpp resources/desktop.qrc)

target_link_libraries(Gramsleuth PRIVATE gramsleuth_ui Qt6::Widgets)
target_compile_features(Gramsleuth PRIVATE cxx_std_20)

set_target_properties(Gramsleuth PROPERTIES
    OUTPUT_NAME "Gramsleuth"
    RUNTIME_OUTPUT_DIRECTORY "${CMAKE_CURRENT_BINARY_DIR}/app"
    WIN32_EXECUTABLE TRUE
)

if(WIN32)
    add_custom_command(TARGET Gramsleuth POST_BUILD
        COMMAND Qt6::windeployqt
                --no-translations
                --no-system-d3d-compiler
                "$<TARGET_FILE:Gramsleuth>"
        COMMENT "Deploying Qt runtime next to Gramsleuth.exe"
        VERBATIM
    )
endif()

if(BUILD_TESTING)
    find_package(GTest CONFIG REQUIRED)
    include(GoogleTest)

    add_executable(gramsleuth_smoke_test tests/smoke_test.cpp)
    target_link_libraries(gramsleuth_smoke_test PRIVATE Qt6::Test)
    target_compile_features(gramsleuth_smoke_test PRIVATE cxx_std_20)
    add_test(NAME smoke COMMAND gramsleuth_smoke_test)

    add_executable(main_window_test tests/app/main_window_test.cpp)
    target_link_libraries(main_window_test PRIVATE gramsleuth_ui Qt6::Test)
    target_compile_features(main_window_test PRIVATE cxx_std_20)
    add_test(NAME app_navigation COMMAND main_window_test)

    add_executable(core_types_test tests/core/core_types_test.cpp)
    target_include_directories(core_types_test PRIVATE ${CMAKE_CURRENT_SOURCE_DIR}/src)
    target_link_libraries(core_types_test PRIVATE Qt6::Test)
    target_compile_features(core_types_test PRIVATE cxx_std_20)
    add_test(NAME core_types COMMAND core_types_test)

    add_executable(connection_manager_test tests/db/connection_manager_test.cpp)
    target_link_libraries(connection_manager_test PRIVATE gramsleuth_db Qt6::Test)
    target_compile_features(connection_manager_test PRIVATE cxx_std_20)
    add_test(NAME db_connection_manager COMMAND connection_manager_test -o -,txt)

    add_executable(sqlite_provider_test tests/db/sqlite_provider_test.cpp)
    target_link_libraries(sqlite_provider_test PRIVATE gramsleuth_db Qt6::Test)
    target_compile_features(sqlite_provider_test PRIVATE cxx_std_20)
    add_test(NAME db_sqlite_provider COMMAND sqlite_provider_test)

    add_executable(postgres_provider_test tests/db/postgres_provider_test.cpp)
    target_link_libraries(postgres_provider_test PRIVATE gramsleuth_db Qt6::Concurrent Qt6::Test)
    target_compile_features(postgres_provider_test PRIVATE cxx_std_20)
    add_test(NAME db_postgres_provider COMMAND postgres_provider_test)

    add_executable(postgres_importer_test tests/db/postgres_importer_test.cpp)
    target_link_libraries(postgres_importer_test PRIVATE gramsleuth_db Qt6::Test)
    target_compile_features(postgres_importer_test PRIVATE cxx_std_20)
    add_test(NAME db_postgres_importer COMMAND postgres_importer_test)

    add_executable(data_service_test tests/db/data_service_test.cpp)
    target_link_libraries(data_service_test PRIVATE gramsleuth_db Qt6::Test)
    target_compile_features(data_service_test PRIVATE cxx_std_20)
    add_test(NAME db_data_service COMMAND data_service_test)

    add_executable(validator_test tests/db/validator_test.cpp)
    target_link_libraries(validator_test PRIVATE gramsleuth_db Qt6::Test)
    target_compile_features(validator_test PRIVATE cxx_std_20)
    add_test(NAME db_validator COMMAND validator_test)

    add_executable(sqlite_importer_test tests/db/sqlite_importer_test.cpp)
    target_link_libraries(sqlite_importer_test PRIVATE gramsleuth_db Qt6::Test)
    target_compile_features(sqlite_importer_test PRIVATE cxx_std_20)
    add_test(NAME db_sqlite_importer COMMAND sqlite_importer_test)

    add_executable(bulk_importer_test tests/db/bulk_importer_test.cpp)
    target_link_libraries(bulk_importer_test PRIVATE gramsleuth_db Qt6::Test)
    target_compile_features(bulk_importer_test PRIVATE cxx_std_20)
    add_test(NAME db_bulk_importer COMMAND bulk_importer_test)

    add_executable(import_queue_test tests/db/import_queue_test.cpp)
    target_link_libraries(import_queue_test PRIVATE gramsleuth_db Qt6::Test)
    target_compile_features(import_queue_test PRIVATE cxx_std_20)
    add_test(NAME db_import_queue COMMAND import_queue_test)

    add_executable(transfer_test tests/db/transfer_test.cpp)
    target_link_libraries(transfer_test PRIVATE gramsleuth_db Qt6::Test)
    target_compile_features(transfer_test PRIVATE cxx_std_20)
    add_test(NAME db_transfer COMMAND transfer_test)

    add_executable(repository_parity_test tests/db/repository_parity_test.cpp)
    target_link_libraries(repository_parity_test PRIVATE gramsleuth_db Qt6::Test)
    target_compile_features(repository_parity_test PRIVATE cxx_std_20)
    set(repository_parity_cases
        userLookupAndEscapedSearchMatchTypeScript
        paginationIsDeterministicWithNullUsernames
        historicalQueriesUseHalfOpenIntervals
        historyIsNewestFirst
        setOperationsAndGraphEdgesMatchTypeScript
        followerChangesUseAdjacentSnapshots
        invalidInputsAndCapsAreRejected
        strictSchemaRejectsInvalidRows
        completeGraphIsDeterministic
    )
    foreach(repository_parity_case IN LISTS repository_parity_cases)
        add_test(
            NAME "db_repository_parity.${repository_parity_case}"
            COMMAND repository_parity_test "${repository_parity_case}"
        )
    endforeach()

    add_executable(parity_contract_test
        tests/parity/pagination_contract_test.cpp
        tests/parity/repository_contract_test.cpp
        tests/parity/snapshot_contract_test.cpp
        tests/parity/watermark_contract_test.cpp
    )
    target_include_directories(parity_contract_test PRIVATE tests/parity)
    target_link_libraries(parity_contract_test PRIVATE GTest::gtest_main)
    target_compile_features(parity_contract_test PRIVATE cxx_std_20)
    gtest_discover_tests(parity_contract_test TEST_PREFIX "parity.")

    add_test(NAME qss_policy
        COMMAND ${CMAKE_COMMAND}
                -DINPUT=${CMAKE_CURRENT_SOURCE_DIR}/resources/app.qss
                -P ${CMAKE_CURRENT_SOURCE_DIR}/cmake/ValidateQss.cmake
    )
    add_test(NAME qss_policy_rejects_invalid
        COMMAND ${CMAKE_COMMAND}
                -DINPUT=${CMAKE_CURRENT_SOURCE_DIR}/tests/fixtures/invalid.qss
                -P ${CMAKE_CURRENT_SOURCE_DIR}/cmake/ValidateQss.cmake
    )
    set_tests_properties(qss_policy_rejects_invalid PROPERTIES WILL_FAIL TRUE)
endif()
