find_package(Qt6 6.6 REQUIRED COMPONENTS Widgets Test)

qt_standard_project_setup(REQUIRES 6.6)

qt_add_executable(Gramsleuth WIN32
    src/app/main.cpp
)

target_link_libraries(Gramsleuth PRIVATE Qt6::Widgets)
target_compile_features(Gramsleuth PRIVATE cxx_std_20)

set_target_properties(Gramsleuth PROPERTIES
    OUTPUT_NAME "Gramsleuth"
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
    add_executable(gramsleuth_smoke_test tests/smoke_test.cpp)
    target_link_libraries(gramsleuth_smoke_test PRIVATE Qt6::Test)
    target_compile_features(gramsleuth_smoke_test PRIVATE cxx_std_20)
    add_test(NAME smoke COMMAND gramsleuth_smoke_test)
endif()
